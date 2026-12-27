/**
 * Port Identity collector: wired clients on switch ports.
 *
 * One run (Bull job `port-clients`, every PORT_CLIENT_INTERVAL):
 *   1. read every switch over resolveTransport(device, 'clients'): its own
 *      MAC/ARP/interface/PoE tables in one session (client-readers.js: AOS-CX
 *      REST, Junos NETCONF, AOS-S/IOS/Junos SSH), and each cloud's
 *      wired-client list once per integration (shared by all its switches);
 *   2. build a fleet-wide MAC -> IP map from every ARP table, DHCP snooping
 *      binding and cloud IP;
 *   3. per switch: classify ports (client-merge.js), pick presence (the
 *      switch's own table first, else the cloud's), enrich, then age the
 *      stored sightings (client-aging.js) and write the changes;
 *   4. a MAC now present on one edge port ends its sightings elsewhere (moved).
 *   5. spanning tree per port (the switch's read, else its cloud's) goes on the
 *      port summary, and guard-held ports raise `port.stp-inconsistent`
 *      (stp-alerts.js).
 * A failed or skipped read changes no sighting; PortReadState records it.
 * A read without spanning tree keeps the stored STP state.
 * Between runs, a port.link.down event ends that port's sightings.
 *
 * Read-only towards devices and clouds. Single-instance, like the live monitor.
 */

const { Prisma } = require('@prisma/client');
const { getPrisma } = require('../../config/database');
const settingsService = require('../settings.service');
const { readDirect } = require('./client-readers');
const NetconfClient = require('../device-api/netconf-client');
const CloudProviderFactory = require('../cloud-providers/cloud-provider-factory');
const { CapabilityError } = require('../cloud-providers/errors');
const deviceEvents = require('../device-events.service');
const { resolveTransport } = require('../../utils/transport-router');
const { clientSourcePlan } = require('./client-sources');
const { normalizeMac } = require('../../utils/device-key');
const { normalizePortName } = require('../topology/neighbor');
const {
  classifyPorts, presenceObservations, enrich, linkStates,
} = require('./client-merge');
const aging = require('./client-aging');
const stpAlerts = require('./stp-alerts');
const expectedAlerts = require('./expected-alerts');
const logger = require('../../utils/logger');
const failureLog = require('../../utils/failure-log').createFailureLog('port-clients');

/**
 * Put spanning-tree state on the port summary (mutates `summary`). The
 * switch's own read wins; a cloud's answer (Mist port stats, Central's
 * interfaces list) counts when the switch's read had none; when neither read
 * spanning tree this time, the state stored by the last read of this source
 * is kept (a failed read changes nothing). A port spanning tree holds that
 * the read listed nowhere else (an uplink with no MACs) gets an entry.
 * @returns {Map|null} the ports read this time, or null when not read
 */
function applyStp(summary, { read, previous, uplinkPorts = new Set() }) {
  const entry = (key, label) => {
    if (!summary[key]) summary[key] = { label: label || key, macCount: 0, uplink: uplinkPorts.has(key) };
    return summary[key];
  };
  const fresh = read.direct?.stp instanceof Map ? read.direct.stp
    : read.cloudStp instanceof Map ? read.cloudStp
      : null;
  if (fresh) {
    for (const [key, stp] of fresh) entry(key).stp = stp;
    return fresh;
  }
  for (const [key, value] of Object.entries(previous || {})) {
    if (value?.stp) entry(key, value.label).stp = value.stp;
  }
  return null;
}

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

function emit(event, payload) {
  try {
    const { getIO } = require('../../websocket/socket.handler');
    getIO().emit(event, payload);
  } catch (error) {
    logger.debug(`port-clients: could not emit ${event}: ${error.message}`);
  }
}

// Nullable JSON columns: a plain null would be stored as JSON null, not SQL NULL.
const JSON_COLUMNS = ['lldp', 'profile', 'goneDetail'];
function toDb(data) {
  const out = { ...data };
  for (const k of JSON_COLUMNS) if (k in out && out[k] === null) out[k] = Prisma.DbNull;
  return out;
}

/**
 * Nothing could be read. `errors` and `notes` are keyed by source
 * (`device-rest` | `ssh` | `cloud`): an error is a read that was tried and failed, a
 * note a source that wasn't tried (not configured, not supported).
 */
/**
 * Step 2 of a run, fleet-wide MAC -> { ip, source }: ARP entries from a
 * switch whose MAC table still has the MAC first, then DHCP snooping bindings
 * (an access switch knows its clients' leases even when the router isn't one
 * of ours), then ARP entries whose MAC the switch no longer sees (a router
 * keeps a moved client's old entry until it ages out, up to 30 minutes on
 * AOS-CX), then the clouds' client IPs. First answer wins within each rank.
 */
function fleetAddresses(reads) {
  const out = new Map();
  const learn = (mac, ip, source) => {
    if (mac && ip && !out.has(mac)) out.set(mac, { ip, source });
  };
  const seenBy = (read) => new Set((read?.direct?.observations || []).map((o) => o.mac));
  const arp = reads.map(({ read }) => ({ entries: read?.direct?.arp || [], seen: seenBy(read) }));
  for (const { entries, seen } of arp) for (const a of entries) if (seen.has(a.mac)) learn(a.mac, a.ip, 'arp');
  for (const { read } of reads) for (const b of read?.direct?.bindings || []) learn(b.mac, b.ip, 'dhcp-snooping');
  for (const { entries } of arp) for (const a of entries) learn(a.mac, a.ip, 'arp');
  for (const { read } of reads) for (const c of read?.cloud || []) learn(c.mac, c.ip, 'arp');
  return out;
}

/** This run's ARP entries from switches whose MAC table has the MAC: Map MAC -> IP (first wins). */
function liveArp(reads) {
  const out = new Map();
  for (const { read } of reads) {
    const seen = new Set((read?.direct?.observations || []).map((o) => o.mac));
    for (const a of read?.direct?.arp || []) if (a.mac && a.ip && seen.has(a.mac) && !out.has(a.mac)) out.set(a.mac, a.ip);
  }
  return out;
}

class ReadSkip extends Error {
  constructor(message, status = 'skipped', { errors = {}, notes = {} } = {}) {
    super(message);
    this.status = status;
    this.errors = errors;
    this.notes = notes;
  }
}


function vendorOf(mac) {
  try {
    return require('../discovery.service').lookupVendor(mac);
  } catch {
    return null;
  }
}

class PortClientService {
  constructor() {
    this.intervalMs = num(process.env.PORT_CLIENT_INTERVAL, 1800000);
    this.concurrency = num(process.env.PORT_CLIENT_CONCURRENCY, 4);
    this.missLimit = num(process.env.PORT_CLIENT_MISS_LIMIT, aging.DEFAULTS.missLimit);
    this.retentionDays = num(process.env.PORT_CLIENT_RETENTION_DAYS, 30);
    this.listening = false;
    // Whether collection runs, and why not ('settings' | 'server'). Set from
    // the saved settings by port-client-config.service.js syncSchedule().
    this.collection = {
      enabled: process.env.PORT_CLIENTS_ENABLED !== 'false',
      reason: process.env.PORT_CLIENTS_ENABLED === 'false' ? 'server' : null,
    };
  }

  /** Apply the effective settings (port-client-config.service.js). */
  configure({ enabled, intervalMs, reason = null }) {
    this.intervalMs = num(intervalMs, this.intervalMs);
    this.collection = { enabled: !!enabled, reason: enabled ? null : reason };
    if (enabled) this.start();
  }

  /** Subscribe to link-down events (idempotent). */
  start() {
    if (this.listening) return;
    this.listening = true;
    deviceEvents.events.on('recorded', (event) => {
      if (event?.type !== 'port.link.down' || !event.port) return;
      this.portWentDown(event.deviceId, event.port, new Date(event.occurredAt || Date.now()))
        .catch((error) => logger.warn(`port-clients: link-down update failed: ${error.message}`));
    });
  }

  async portWentDown(deviceId, port, at = new Date()) {
    const prisma = getPrisma();
    const rows = await prisma.portClient.findMany({
      where: { deviceId, port: normalizePortName(port), state: { not: 'gone' } },
    });
    const updates = aging.linkDownUpdates(rows, port, at);
    for (const u of updates) await prisma.portClient.update({ where: { id: u.id }, data: toDb(u.data) });
    if (updates.length) emit('ports:updated', { deviceId });
    return updates.length;
  }

  /**
   * A cloud's wired clients, read once per integration per run, indexed by
   * switch serial and switch MAC.
   */
  cloudClients(provider, run) {
    const key = provider.integration.id;
    if (!run.cloud.has(key)) {
      run.cloud.set(key, provider.listWiredClients({ windowMs: 2 * this.intervalMs }).then((list) => {
        const bySerial = new Map();
        const byMac = new Map();
        for (const o of list) {
          if (o.switch?.serial) {
            if (!bySerial.has(o.switch.serial)) bySerial.set(o.switch.serial, []);
            bySerial.get(o.switch.serial).push(o);
          }
          const mac = normalizeMac(o.switch?.mac);
          if (mac) {
            if (!byMac.has(mac)) byMac.set(mac, []);
            byMac.get(mac).push(o);
          }
        }
        return { bySerial, byMac };
      }));
    }
    return run.cloud.get(key);
  }

  /** The cloud's observations for one switch, or null when it has none. */
  async cloudFor(device, run) {
    if (device.managementMode !== 'cloud') return null;
    const provider = await CloudProviderFactory.forDevice(device);
    if (!provider.supports('wired-clients')) throw new CapabilityError(`${provider.label} does not support wired clients`);
    const index = await this.cloudClients(provider, run);
    const list = (device.serial && index.bySerial.get(device.serial))
      || index.byMac.get(normalizeMac(device.macAddress))
      || [];
    return { list, label: provider.label };
  }

  /**
   * The cloud's spanning-tree state for one switch (capability 'port-stp'),
   * read once per integration per run: a Map of ports, or null when the
   * cloud has none for it (not read; the stored state is kept). Never throws.
   */
  async cloudStpFor(device, run) {
    if (device.managementMode !== 'cloud' || (!device.serial && !device.macAddress)) return null;
    try {
      const provider = await CloudProviderFactory.forDevice(device);
      if (!provider.supports('port-stp')) return null;
      const key = provider.integration.id;
      if (!run.stp) run.stp = new Map();
      if (!run.stp.has(key)) run.stp.set(key, provider.listPortStp().catch((error) => {
        logger.warn(`port-clients: ${provider.label} spanning-tree read failed: ${error.message}`);
        return new Map();
      }));
      // Keyed by serial (Central) or switch MAC (Mist).
      const answer = await run.stp.get(key);
      const entry = (device.serial && answer.get(device.serial)) || answer.get(normalizeMac(device.macAddress));
      return entry?.ports instanceof Map ? entry.ports : null;
    } catch (error) {
      logger.debug(`port-clients: no cloud spanning tree for ${device.name}: ${error.message}`);
      return null;
    }
  }

  /**
   * Read one switch. Never writes.
   * @returns {{ direct: {observations, infraPorts, arp, ifaces, poe, stp?, bindings}|null, cloud: Object[]|null,
   *   cloudStp?: Map|null,
   *   source: 'device-rest'|'ssh'|'cloud', label, errors: { [source]: string }, notes: { [source]: string },
   *   directWarning?: string }}
   * @throws {ReadSkip} when nothing could be read
   */
  async readDevice(device, run) {
    const needsCredential = resolveTransport(device, 'clients').some((t) => t !== 'cloud');
    const credentials = needsCredential ? await settingsService.getDeviceCredentialsForUse(device.id) : null;
    const plan = clientSourcePlan(device, { hasCredential: !!credentials || !!device.apiCredentialId });
    if (!plan.supported) {
      throw new ReadSkip(`No client source for platform "${plan.platform || 'unknown'}" yet`, 'unsupported');
    }
    const out = {
      direct: null, cloud: null, notes: {}, errors: {},
    };
    let directFailed = false;

    for (const { source, ready, note } of plan.sources) {
      if (!ready) {
        out.notes[source] = note;
        continue;
      }
      if (source === 'cloud') {
        try {
          const cloud = await this.cloudFor(device, run);
          if (cloud) {
            out.cloud = cloud.list;
            out.cloudStp = await this.cloudStpFor(device, run);
            if (!out.direct) {
              out.source = 'cloud';
              out.label = cloud.label;
            }
          } else out.notes.cloud = 'the switch is not cloud-managed';
        } catch (error) {
          if (error instanceof CapabilityError) out.notes.cloud = error.message;
          else out.errors.cloud = error.message;
        }
        continue;
      }
      // A direct transport. The next one is only a fallback for a transport
      // the switch doesn't offer (NETCONF off), never a retry of a failure:
      // an unreachable switch would otherwise be waited for twice.
      if (out.direct || directFailed) {
        out.notes[source] = out.direct ? 'not needed' : 'not tried';
        continue;
      }
      try {
        const direct = await readDirect(device, credentials, source);
        failureLog.ok(`${device.id}:${source}`, `${source} read of ${device.name}`);
        out.direct = direct;
        out.source = source;
        out.label = direct.label;
        if (direct.warnings?.length) out.directWarning = direct.warnings.join('; ');
      } catch (error) {
        if (error.code === NetconfClient.NETCONF_UNAVAILABLE) {
          out.notes[source] = 'NETCONF is not enabled on the switch';
          continue;
        }
        directFailed = true;
        out.errors[source] = error.message;
        failureLog.failed(`${device.id}:${source}`, `${source} read of ${device.name}`, error.message);
      }
    }

    if (!out.direct && !out.cloud) {
      const reasons = [...Object.values(out.errors), ...Object.values(out.notes)];
      throw new ReadSkip(reasons.join('; ') || 'No transport available', Object.keys(out.errors).length ? 'failed' : 'skipped', {
        errors: out.errors, notes: out.notes,
      });
    }
    return out;
  }

  async recordFailure(device, source, message, now) {
    await getPrisma().portReadState.upsert({
      where: { deviceId_source: { deviceId: device.id, source } },
      create: { deviceId: device.id, source, readAt: now, error: message },
      update: { readAt: now, error: message },
    });
  }

  /**
   * Record each source's outcome under its own PortReadState row: a failed
   * read keeps its error there. A source that wasn't tried is not a failure;
   * a row of it that never succeeded (an error filed there before, or left
   * from when it was configured) is dropped, and the Ports view explains the
   * source from clientSourcePlan() instead.
   * @param errors  { [source]: message }
   * @param notes   { [source]: why it wasn't tried }
   */
  async recordOutcome(device, { errors = {}, notes = {} }, now) {
    for (const [source, message] of Object.entries(errors)) await this.recordFailure(device, source, message, now);
    const untried = Object.keys(notes).filter((source) => !errors[source]);
    if (untried.length) {
      await getPrisma().portReadState.deleteMany({
        where: { deviceId: device.id, source: { in: untried }, lastSuccessAt: null },
      });
    }
  }

  /**
   * Turn one switch's read into stored sightings.
   * @param ctx { now, inventoryByMac, arpByMac }
   * @returns {{ changed: number, present: {mac, port}[] }}
   */
  async applyDevice(device, read, ctx) {
    const prisma = getPrisma();
    const { now } = ctx;
    const [links, notes, existing, previous] = await Promise.all([
      prisma.deviceLink.findMany({ where: { deviceId: device.id, active: true } }),
      prisma.portNote.findMany({ where: { deviceId: device.id } }),
      prisma.portClient.findMany({ where: { deviceId: device.id } }),
      prisma.portReadState.findUnique({
        where: { deviceId_source: { deviceId: device.id, source: read.source } },
        select: { portSummary: true },
      }),
    ]);

    const raw = presenceObservations({ direct: read.direct, cloud: read.cloud });
    const { uplinkPorts, apPorts, lldp } = classifyPorts({
      links, infraPorts: read.direct?.infraPorts, observations: raw, inventoryByMac: ctx.inventoryByMac,
    });
    const observed = aging.normalizeObservations(enrich(raw, { arpByMac: ctx.arpByMac, lldp, vendorOf }));
    const linkUp = linkStates(read.direct?.ifaces);
    const { clients, summary } = aging.summarizePorts(observed, { uplinkPorts, apPorts, linkUp });
    // Every physical port and LAG the switch reported, with its own name and
    // description, so the Ports view lists empty ports too.
    for (const [key, p] of read.direct?.ifaces?.ports || []) {
      if (p.type !== 'system' && p.type !== 'lag') continue;
      summary[key] = {
        macCount: 0, uplink: uplinkPorts.has(key), ...summary[key], label: p.port, description: p.description || null,
        ...(typeof p.linkUp === 'boolean' && { linkUp: p.linkUp }),
      };
    }
    // PoE worth showing: a port powering its device, or refusing to.
    for (const [key, poe] of read.direct?.poe || []) {
      if (summary[key] && (poe.status === 'delivering' || poe.status === 'fault')) summary[key].poe = poe;
    }
    // Spanning tree holding a port: blocked while up, or inconsistent.
    const stp = applyStp(summary, { read, previous: previous?.portSummary, uplinkPorts });

    const staticPorts = new Set(notes.filter((n) => n.kind === 'static').map((n) => n.port));
    const byPort = new Map();
    for (const r of existing) {
      if (!byPort.has(r.port)) byPort.set(r.port, []);
      byPort.get(r.port).push(r);
    }
    for (const [port, rows] of byPort) {
      const note = notes.find((n) => n.port === port);
      if (!note || note.kind === 'auto') {
        if (aging.derivePortKind({ clients: rows, now }).kind === 'static') staticPorts.add(port);
      }
    }

    const { create, update, touch } = aging.applyRead(existing, clients, {
      readAt: now, linkUp, staticPorts, missLimit: this.missLimit,
    });
    const source = read.source;
    await prisma.$transaction(async (tx) => {
      if (create.length) {
        await tx.portClient.createMany({ data: create.map((c) => toDb({ ...c, deviceId: device.id })), skipDuplicates: true });
      }
      for (const u of update) await tx.portClient.update({ where: { id: u.id }, data: toDb(u.data) });
      if (touch.length) await tx.portClient.updateMany({ where: { id: { in: touch } }, data: { lastSeen: now } });
      await tx.portReadState.upsert({
        where: { deviceId_source: { deviceId: device.id, source } },
        create: {
          deviceId: device.id, source, readAt: now, lastSuccessAt: now, error: null, portSummary: summary,
          ...(stp && { stpReadAt: now }),
        },
        update: {
          readAt: now, lastSuccessAt: now, error: read.directWarning || null, portSummary: summary,
          // When spanning tree was read: the map tells "nothing blocked" from "not read".
          ...(stp && { stpReadAt: now }),
        },
      });
    });
    // The cloud answered too (it added identity, the switch decided presence):
    // an error left on its row from an earlier run is over.
    if (read.cloud && source !== 'cloud') {
      await prisma.portReadState.updateMany({
        where: { deviceId: device.id, source: 'cloud', error: { not: null } },
        data: { error: null, readAt: now, lastSuccessAt: now },
      });
    }
    await this.recordOutcome(device, {
      errors: Object.fromEntries(Object.entries(read.errors || {}).filter(([s]) => s !== source)),
      notes: read.notes || {},
    }, now);

    const changed = create.length + update.filter((u) => u.data.state || u.data.goneReason).length;
    if (changed) emit('ports:updated', { deviceId: device.id });
    return {
      changed,
      clients: clients.length,
      present: clients.map((c) => ({ mac: c.mac, port: c.port })),
      stp,
      summary,
    };
  }

  /**
   * A MAC present on exactly one edge port in this run ends its live
   * sightings on every other port (moved).
   */
  async applyMoves(placements, now) {
    const prisma = getPrisma();
    const single = [...placements].filter(([, at]) => at.length === 1);
    let moved = 0;
    // One broadcast per switch that lost a client, not one per client.
    const switches = new Set();
    for (let i = 0; i < single.length; i += 1000) {
      const chunk = single.slice(i, i + 1000);
      const rows = await prisma.portClient.findMany({
        where: { mac: { in: chunk.map(([mac]) => mac) }, state: { not: 'gone' } },
      });
      const byMac = new Map();
      for (const r of rows) {
        if (!byMac.has(r.mac)) byMac.set(r.mac, []);
        byMac.get(r.mac).push(r);
      }
      for (const [mac, [at]] of chunk) {
        for (const u of aging.movedUpdates(byMac.get(mac) || [], at, now)) {
          await prisma.portClient.update({ where: { id: u.id }, data: toDb(u.data) });
          switches.add((byMac.get(mac).find((r) => r.id === u.id) || {}).deviceId);
          moved++;
        }
      }
    }
    for (const deviceId of switches) emit('ports:updated', { deviceId });
    return moved;
  }

  /** Read and apply every switch (or `deviceIds`). */
  async collectAll({ deviceIds = null, trigger = 'scheduled' } = {}) {
    const prisma = getPrisma();
    const now = new Date();
    // Where watched devices were before this read, to tell a move afterwards.
    const watchedBefore = await require('../watched-device.service').locations().catch((error) => {
      logger.warn(`port-clients: could not read watched-device locations: ${error.message}`);
      return new Map();
    });
    const [switches, inventory] = await Promise.all([
      prisma.device.findMany({ where: { type: 'switch', ...(deviceIds?.length && { id: { in: deviceIds } }) } }),
      prisma.device.findMany({ where: { macAddress: { not: null } }, select: { id: true, type: true, macAddress: true } }),
    ]);
    const inventoryByMac = new Map(inventory.map((d) => [normalizeMac(d.macAddress), { id: d.id, type: d.type }]).filter(([m]) => m));

    // 1. Reads.
    const run = { cloud: new Map() };
    const reads = [];
    let next = 0;
    const worker = async () => {
      while (next < switches.length) {
        const device = switches[next++];
        try {
          reads.push({ device, read: await this.readDevice(device, run) });
        } catch (error) {
          if (error instanceof ReadSkip) {
            reads.push({
              device, status: error.status, reason: error.message, errors: error.errors, notes: error.notes,
            });
          } else {
            // Unexpected: not tied to one source, so filed under the first one tried.
            const first = resolveTransport(device, 'clients')[0] || 'device-rest';
            reads.push({
              device, status: 'failed', reason: error.message, errors: { [first]: error.message },
            });
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, switches.length) }, worker));

    const arpByMac = fleetAddresses(reads);

    // 3. Apply per switch.
    const results = [];
    const placements = new Map();
    for (const {
      device, read, status, reason, errors, notes,
    } of reads) {
      if (!read) {
        await this.recordOutcome(device, { errors, notes }, now)
          .catch((error) => logger.warn(`port-clients: could not record failure for ${device.name}: ${error.message}`));
        results.push({ deviceId: device.id, name: device.name, status, reason });
        continue;
      }
      try {
        const r = await this.applyDevice(device, read, { now, inventoryByMac, arpByMac });
        // Spanning tree read this time: open/clear the guard-held port alerts.
        await stpAlerts.reconcile(device, r.stp, r.summary);
        for (const p of r.present) {
          if (!placements.has(p.mac)) placements.set(p.mac, []);
          placements.get(p.mac).push({ deviceId: device.id, port: p.port });
        }
        results.push({
          deviceId: device.id, name: device.name, status: 'ok', source: read.label, clients: r.clients, changed: r.changed,
        });
      } catch (error) {
        logger.error(`port-clients: could not record ${device.name}: ${error.message}`);
        results.push({ deviceId: device.id, name: device.name, status: 'failed', reason: error.message });
      }
    }

    // 4. Moves, then retention.
    const moved = await this.applyMoves(placements, now)
      .catch((error) => { logger.warn(`port-clients: move detection failed: ${error.message}`); return 0; });
    await this.prune().catch((error) => logger.warn(`port-clients: prune failed: ${error.message}`));
    // Pinned devices (a port note's expected MAC) missing from their port, on
    // the switches read this time; after moves, so a moved one says where.
    await expectedAlerts.reconcile(results.filter((r) => r.status === 'ok').map((r) => r.deviceId));

    const summary = {
      trigger,
      total: switches.length,
      ok: results.filter((r) => r.status === 'ok').length,
      failed: results.filter((r) => r.status === 'failed').length,
      skipped: results.filter((r) => r.status === 'skipped' || r.status === 'unsupported').length,
      clients: results.reduce((sum, r) => sum + (r.clients || 0), 0),
      changed: results.reduce((sum, r) => sum + (r.changed || 0), 0),
      moved,
      completedAt: new Date().toISOString(),
    };
    emit('ports:collected', summary);
    // Watched devices (best effort, none of these throw): a MAC for those
    // without one, the address their MAC now has, and port moves.
    const watched = require('../watched-device.service');
    await watched.learnMacs();
    await watched.followFromPortClients(liveArp(reads));
    const movedIds = new Set();
    await watched.recordMoves(watchedBefore, movedIds);
    // A read of some switches (Read now) saw a watched device without an
    // address: its router may be a switch that wasn't read, so read them all.
    if (deviceIds?.length) {
      const names = await watched.addressesWanted(switches.map((s) => s.id), movedIds);
      if (names.length) summary.followUp = await this.queueFollowUp(names);
    }
    logger.info(`port-clients: read ${summary.ok}/${summary.total} switch(es), ${summary.clients} client(s), ${summary.changed} change(s), ${moved} moved`);
    return { ...summary, results };
  }

  /**
   * Queue one read of every switch, for the watched devices `names` whose
   * address the last read didn't have; nothing when one is already waiting.
   * A full read never queues another. Never throws.
   * @returns {Promise<boolean>} whether a read was queued
   */
  async queueFollowUp(names) {
    try {
      const queue = require('../../config/bull').getQueue('portClients');
      const waiting = await queue.getWaiting();
      if (waiting.some((job) => job.name === 'collect' && !job.data?.deviceIds?.length)) return false;
      await queue.add('collect', { deviceIds: null, triggeredBy: 'follow-up', reason: `address of ${names.join(', ')}` }, { attempts: 1 });
      logger.info(`port-clients: reading every switch for the address of ${names.join(', ')}`);
      return true;
    } catch (error) {
      logger.warn(`port-clients: could not queue the follow-up read: ${error.message}`);
      return false;
    }
  }

  /**
   * Drop gone sightings past retention, keeping each port's newest (a later
   * sighting on the port exists; equal times fall back to the id). Looks only
   * at the rows past retention: the earlier form sorted the whole table on
   * every collection run.
   */
  async prune() {
    const cutoff = new Date(Date.now() - this.retentionDays * 24 * 60 * 60 * 1000);
    return getPrisma().$executeRaw`
      DELETE FROM "PortClient" c
      WHERE c."state" = 'gone' AND c."goneAt" < ${cutoff}
        AND EXISTS (
          SELECT 1 FROM "PortClient" n
          WHERE n."deviceId" = c."deviceId" AND n."port" = c."port" AND n."id" <> c."id"
            AND (n."lastSeen" > c."lastSeen" OR (n."lastSeen" = c."lastSeen" AND n."id" > c."id"))
        )`;
  }
}

module.exports = new PortClientService();
module.exports.ReadSkip = ReadSkip;
module.exports.clientSourcePlan = clientSourcePlan;
module.exports.fleetAddresses = fleetAddresses;
module.exports.liveArp = liveArp;
module.exports.applyStp = applyStp;
