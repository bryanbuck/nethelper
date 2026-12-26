/**
 * Network topology: collects LLDP/CDP neighbor tables over the transports
 * NetHelper already uses (AOS-CX REST, Junos NETCONF, SSH CLI, and the cloud
 * planes' neighbor views for devices none of those reach: Mist relays its
 * devices' LLDP, Central serves site topology), stores them as DeviceLink rows,
 * records link changes, and builds the Network Map graph.
 *
 * Read-only on every device. Nothing here needs switch-side setup: LLDP (and
 * CDP on Cisco) is on by default.
 */

const { WATCHED_TYPE } = require('../../constants/watched-devices');
const { Prisma } = require('@prisma/client');
const { getPrisma } = require('../../config/database');
const settingsService = require('../settings.service');
const sshDeviceService = require('../ssh-device.service');
const devicePollerService = require('../device-poller.service');
const JunosAPI = require('../device-api/junos-api');
const NetconfClient = require('../device-api/netconf-client');
const CloudProviderFactory = require('../cloud-providers/cloud-provider-factory');
const { CapabilityError } = require('../cloud-providers/errors');
const { resolveTransport } = require('../../utils/transport-router');
const { detectPlatform, isCxRestCapable } = require('../../utils/device-platform');
const { reconcileLinks } = require('./link-diff');
const { makeWanSnapshot } = require('./wan-snapshot');
const { buildGraph, buildResolver, discoveredSummary } = require('./graph');
const { stpByDeviceFrom } = require('./link-stp');
const logger = require('../../utils/logger');
const failureLog = require('../../utils/failure-log').createFailureLog('topology');
const { mapPool } = require('../../utils/pool');
const watchedDeviceService = require('../watched-device.service');
const { normalizeMac } = require('../../utils/device-key');

const num = (value, fallback) => {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const DEVICE_FIELDS = {
  id: true,
  name: true,
  type: true,
  vendor: true,
  platform: true,
  model: true,
  ipAddress: true,
  macAddress: true,
  location: true,
  managementMode: true,
  pingStatus: true,
  cloudStatus: true,
  checkStatus: true,
};

const MAX_LAYOUT_NODES = 5000;
const SCOPE_RE = /^(all|site:.{1,200})$/;

/** A collection that could not run: no transport, credentials or capability. */
class TopologySkip extends Error {
  constructor(message, status = 'skipped') {
    super(message);
    this.status = status; // skipped | unsupported
  }
}

function emit(event, payload) {
  try {
    // Lazy: the socket server isn't up in tests or CLI scripts.
    const { getIO } = require('../../websocket/socket.handler');
    getIO().emit(event, payload);
  } catch (error) {
    logger.debug(`topology: could not emit ${event}: ${error.message}`);
  }
}

/**
 * DeviceTopologyState VLAN columns for a successful collection. A failed
 * VLAN read keeps the last snapshot (and says why); a transport without
 * VLAN data clears it, so a stale one never outlives a transport change.
 */
function vlanState(result, now) {
  if (result.vlanError) return { vlanError: result.vlanError };
  return {
    vlans: result.vlans || Prisma.DbNull,
    vlanSource: result.vlans ? result.vlanSource || result.source : null,
    vlanCollectedAt: result.vlans ? now : null,
    vlanError: null,
  };
}

/**
 * The same for the VXLAN columns. Only AOS-CX REST reads VXLAN state so far;
 * every other transport clears it.
 */
function vxlanState(result, now) {
  if (result.vxlanError) return { vxlanError: result.vxlanError };
  return {
    vxlan: result.vxlan || Prisma.DbNull,
    vxlanSource: result.vxlan ? result.source : null,
    vxlanCollectedAt: result.vxlan ? now : null,
    vxlanError: null,
  };
}

/** The same for the way out (wan-snapshot.js): uplinks, default routes, public address. */
function wanState(result, now) {
  if (result.wanError) return { wanError: result.wanError };
  return {
    wan: result.wan || Prisma.DbNull,
    wanSource: result.wan ? result.wanSource || result.source : null,
    wanCollectedAt: result.wan ? now : null,
    wanError: null,
  };
}

/** Per-collection-run state: one cloud neighbor read per integration. */
const newRun = () => ({ cloudNeighbors: new Map() });

class TopologyService {
  constructor() {
    this.concurrency = num(process.env.TOPOLOGY_CONCURRENCY, 4);
    this.retentionDays = num(process.env.TOPOLOGY_CHANGE_RETENTION_DAYS, 90);
  }

  /**
   * A cloud plane's neighbor table for all of its devices, read once per
   * collection run (`run.cloudNeighbors`) and shared by every device on it.
   */
  cloudNeighbors(provider, run) {
    const key = provider.integration.id;
    if (!run.cloudNeighbors.has(key)) run.cloudNeighbors.set(key, provider.listNeighbors());
    return run.cloudNeighbors.get(key);
  }

  /**
   * VLANs and the way out for a cloud-managed device whose links came over a
   * local transport: the cloud's view (Mist), from the read the run shares
   * anyway. `{ vlans: null }` for a direct device or a cloud without one.
   */
  async cloudExtras(device, run) {
    if (device.managementMode !== 'cloud') return { vlans: null };
    try {
      const provider = await CloudProviderFactory.forDevice(device);
      if (!provider.supports('topology')) return { vlans: null };
      const entry = (await this.cloudNeighbors(provider, run)).get(device.serial);
      return {
        vlans: entry?.vlans || null,
        ...(entry?.vlans && { vlanSource: provider.label }),
        ...(entry?.wan && { wan: entry.wan, wanSource: provider.label }),
      };
    } catch (error) {
      return { vlans: null, vlanError: `${error.message}`, wanError: `${error.message}` };
    }
  }

  /**
   * VLANs for a device whose links came from its cloud: the bulk read's
   * (Mist), else a per-switch read where the provider has one (Central).
   * A failed read is `vlanError`; the links still count.
   */
  async switchVlans(device, provider, entry) {
    if (entry.vlans !== undefined) return { vlans: entry.vlans };
    if (device.type !== 'switch' || !provider.supports('switch-vlans')) return { vlans: null };
    try {
      return { vlans: await provider.getSwitchVlans(device.serial) };
    } catch (error) {
      logger.debug(`topology: no VLANs from ${provider.label} for ${device.name}: ${error.message}`);
      return { vlans: null, vlanError: `${error.message}` };
    }
  }

  /**
   * Read one device's neighbor table over the first transport that answers,
   * and its VLAN membership where that transport has it (AOS-CX REST, Mist,
   * Central's per-switch read).
   * `vlans` is a snapshot (vlan-membership.js), or null when the transport
   * gives none; `vlanError` is set when the VLAN read failed (links still count).
   * `vxlan`/`vxlanError` likewise (vxlan-membership.js; AOS-CX REST only), and
   * `wan`/`wanError` (wan-snapshot.js; AOS-CX REST, IOS over SSH, Mist, Central gateways).
   * @param {Object} [run] - per-run state from collectAll (shared cloud reads)
   * @returns {Promise<{neighbors: Object[], identity: {chassisId, sysName}, source: string, vlans: Object|null, vlanError?: string, vxlan?: Object|null, vxlanError?: string, wan?: Object|null, wanError?: string}>}
   * @throws {TopologySkip} when no transport can run; other errors are real failures
   */
  async collectNeighbors(device, run = newRun()) {
    const transports = resolveTransport(device, 'topology');
    if (!transports.length) {
      throw new TopologySkip(
        `No neighbor source for platform "${detectPlatform(device) || 'unknown'}" yet`,
        'unsupported'
      );
    }

    const credentials = await settingsService.getDeviceCredentialsForUse(device.id);
    const skipped = [];

    for (const transport of transports) {
      if (transport === 'device-rest') {
        if (!device.ipAddress || !credentials) {
          skipped.push('device API needs an IP address and a linked credential');
          continue;
        }
        if (isCxRestCapable(device)) {
          return devicePollerService.withCxSession(device, credentials, async (api) => {
            const neighbors = await api.getLldpNeighbors();
            let identity = { chassisId: null, sysName: null };
            try {
              identity = await api.getLldpIdentity();
            } catch (error) {
              logger.debug(`topology: no LLDP identity from ${device.name}: ${error.message}`);
            }
            let vlans = null;
            let vlanError;
            try {
              vlans = await api.getVlanMembership();
            } catch (error) {
              vlanError = error.message;
              logger.debug(`topology: no VLANs from ${device.name}: ${error.message}`);
            }
            let vxlan = null;
            let vxlanError;
            try {
              vxlan = await api.getVxlanState();
            } catch (error) {
              vxlanError = error.message;
              logger.debug(`topology: no VXLAN state from ${device.name}: ${error.message}`);
            }
            let wan = null;
            let wanError;
            try {
              wan = makeWanSnapshot({ routes: await api.getDefaultRoutes() });
            } catch (error) {
              wanError = error.message;
              logger.debug(`topology: no default route from ${device.name}: ${error.message}`);
            }
            return {
              neighbors, identity, source: 'AOS-CX REST', vlans, vlanError, vxlan, vxlanError, wan, wanError,
            };
          });
        }
        if (detectPlatform(device) === 'junos') {
          try {
            const result = await new JunosAPI(device, credentials).getLldpTopology();
            return { ...result, source: 'Junos NETCONF', ...(await this.cloudExtras(device, run)) };
          } catch (error) {
            // NETCONF is off by default on Junos; the SSH CLI is next in the matrix.
            if (error.code !== NetconfClient.NETCONF_UNAVAILABLE) throw error;
            skipped.push('NETCONF is not enabled on the device');
            continue;
          }
        }
        skipped.push(`no device API client for platform "${detectPlatform(device)}"`);
        continue;
      }

      if (transport === 'cloud') {
        try {
          const provider = await CloudProviderFactory.forDevice(device);
          const entry = (await this.cloudNeighbors(provider, run)).get(device.serial);
          if (!entry) {
            skipped.push(`${provider.label} has no neighbor data for this device`);
            continue;
          }
          if (!entry.online) {
            // Its last report would be stale; keep the links last collected.
            skipped.push(`${provider.label} reports the device offline`);
            continue;
          }
          return {
            neighbors: entry.neighbors, identity: entry.identity, source: provider.label, wan: entry.wan || null,
            ...(await this.switchVlans(device, provider, entry)),
          };
        } catch (error) {
          if (error instanceof CapabilityError) {
            skipped.push(error.message);
            continue;
          }
          throw error;
        }
      }

      if (transport === 'ssh') {
        if (!device.ipAddress || !credentials) {
          skipped.push('SSH needs an IP address and a linked credential');
          continue;
        }
        const result = await sshDeviceService.getNeighbors(device, credentials);
        // VLANs from the CLI where the profile reads them (IOS), else from the cloud.
        if (result.vlans || result.vlanError) return { ...result, source: 'SSH' };
        return { ...result, source: 'SSH', ...(await this.cloudExtras(device, run)) };
      }
    }

    // Every transport declined. A missing capability is "unsupported"; a
    // missing IP/credential is something the user can fix ("skipped").
    const onlyCapability = skipped.length && skipped.every((s) => /does not support/.test(s));
    throw new TopologySkip(skipped.join('; ') || 'No transport available', onlyCapability ? 'unsupported' : 'skipped');
  }

  /**
   * Collect, reconcile and persist one device.
   * @returns {Promise<{deviceId, name, status, reason?, neighbors?, changes?}>}
   */
  async collectDevice(device, run = newRun()) {
    const prisma = getPrisma();
    const now = new Date();
    const prior = await prisma.deviceTopologyState.findUnique({ where: { deviceId: device.id } });

    let result;
    try {
      result = await this.collectNeighbors(device, run);
    } catch (error) {
      const status = error instanceof TopologySkip ? error.status : 'failed';
      if (status === 'failed') failureLog.failed(device.id, `collecting ${device.name}`, error.message);
      await prisma.deviceTopologyState.upsert({
        where: { deviceId: device.id },
        create: { deviceId: device.id, status, reason: error.message, collectedAt: now },
        update: { status, reason: error.message, collectedAt: now },
      });
      return { deviceId: device.id, name: device.name, status, reason: error.message };
    }

    failureLog.ok(device.id, `collecting ${device.name}`);

    const existing = await prisma.deviceLink.findMany({ where: { deviceId: device.id } });
    const { creates, updates, changes } = reconcileLinks(existing, result.neighbors, {
      now,
      initial: !prior?.lastSuccessAt,
    });

    const state = {
      status: 'ok',
      reason: null,
      source: result.source,
      chassisId: result.identity?.chassisId || null,
      sysName: result.identity?.sysName || null,
      neighborCount: result.neighbors.length,
      collectedAt: now,
      lastSuccessAt: now,
      ...vlanState(result, now),
      ...vxlanState(result, now),
      ...wanState(result, now),
    };
    await prisma.$transaction([
      ...creates.map((data) => prisma.deviceLink.create({ data: { ...data, deviceId: device.id } })),
      ...updates.map(({ id, data }) => prisma.deviceLink.update({ where: { id }, data })),
      ...(changes.length
        ? [prisma.topologyChange.createMany({
          data: changes.map((c) => ({ ...c, deviceId: device.id, occurredAt: now })),
        })]
        : []),
      prisma.deviceTopologyState.upsert({
        where: { deviceId: device.id },
        create: { deviceId: device.id, ...state },
        update: state,
      }),
    ]);

    return {
      deviceId: device.id,
      name: device.name,
      status: 'ok',
      source: result.source,
      neighbors: result.neighbors.length,
      changes: changes.length,
    };
  }

  /**
   * Collect every device (or the given ones) with bounded concurrency. AOS-CX
   * allows few REST sessions per user, and the live monitor holds one per
   * watched switch, so this never opens more than one session per device.
   */
  async collectAll({ deviceIds = null, trigger = 'scheduled' } = {}) {
    const prisma = getPrisma();
    // Network gear only: a watched device (type endpoint) has no neighbor table to read.
    const devices = await prisma.device.findMany({
      where: { type: { not: WATCHED_TYPE }, ...(deviceIds?.length && { id: { in: deviceIds } }) },
    });
    const results = [];
    const run = newRun();
    let done = 0;
    emit('topology:progress', { done: 0, total: devices.length, trigger });

    await mapPool(devices, this.concurrency, async (device) => {
      let result;
      try {
        result = await this.collectDevice(device, run);
      } catch (error) {
        // Persisting failed (database), not the device read.
        logger.error(`topology: could not record ${device.name}: ${error.message}`);
        result = { deviceId: device.id, name: device.name, status: 'failed', reason: error.message };
      }
      results.push(result);
      done++;
      emit('topology:progress', {
        done, total: devices.length, deviceId: device.id, status: result.status, trigger,
      });
    });

    await this.prune().catch((error) => logger.warn(`topology: prune failed: ${error.message}`));

    const summary = {
      trigger,
      total: devices.length,
      ok: results.filter((r) => r.status === 'ok').length,
      failed: results.filter((r) => r.status === 'failed').length,
      skipped: results.filter((r) => r.status === 'skipped' || r.status === 'unsupported').length,
      changes: results.reduce((sum, r) => sum + (r.changes || 0), 0),
      completedAt: new Date().toISOString(),
    };
    emit('topology:updated', summary);
    logger.info(`topology: collected ${summary.ok}/${summary.total} device(s), ${summary.changes} change(s)`);
    return { ...summary, results };
  }

  /** Drop changes, and links unseen for longer than the retention window. */
  async prune() {
    const prisma = getPrisma();
    const cutoff = new Date(Date.now() - this.retentionDays * 24 * 60 * 60 * 1000);
    await prisma.topologyChange.deleteMany({ where: { occurredAt: { lt: cutoff } } });
    await prisma.deviceLink.deleteMany({ where: { active: false, lastSeen: { lt: cutoff } } });
  }

  /** Unimported discovery hosts, newest sighting per IP. */
  async loadDiscovered() {
    const rows = await getPrisma().discoveredDevice.findMany({
      where: { status: 'new' },
      orderBy: { createdAt: 'desc' },
      take: 5000,
    });
    const seen = new Set();
    return rows.filter((r) => {
      if (seen.has(r.ipAddress)) return false;
      seen.add(r.ipAddress);
      return true;
    });
  }

  /**
   * @param {object} [opts]
   * @param {boolean} [opts.linksOnly=false] skip what only the map shows: the
   *   VLAN overlay's edge (loadVlanEdge), spanning tree on links (loadStp) and
   *   the clouds beyond the gateways (beyond.js).
   *   Callers that only walk links (the blast_radius tool) pass true.
   */
  async getGraph({ site = null, includeDiscovered = false, linksOnly = false } = {}) {
    const prisma = getPrisma();
    const [devices, links, states, discovered] = await Promise.all([
      prisma.device.findMany({ select: DEVICE_FIELDS, orderBy: { name: 'asc' } }),
      prisma.deviceLink.findMany({ where: { active: true } }),
      prisma.deviceTopologyState.findMany(),
      this.loadDiscovered(),
    ]);
    const [edge, stp, clouds, hopSightings] = linksOnly
      ? [{}, null, null, []]
      : await Promise.all([this.loadVlanEdge({ devices, links }), this.loadStp(), prisma.mapCloud.findMany({ orderBy: { createdAt: 'asc' } }), this.loadHopSightings(states)]);
    return buildGraph({
      devices, links, states, discovered, site, includeDiscovered, edge, stp, clouds, hopSightings,
    });
  }

  /**
   * Spanning tree per switch port as Port Identity last read it (link-stp.js),
   * for the map's links. Best effort: null leaves STP off the map.
   */
  async loadStp() {
    try {
      const rows = await getPrisma().portReadState.findMany({
        select: {
          deviceId: true, readAt: true, stpReadAt: true, portSummary: true,
        },
      });
      return stpByDeviceFrom(rows);
    } catch (error) {
      logger.warn(`Network Map: spanning-tree state unavailable: ${error.message}`);
      return null;
    }
  }

  /**
   * The switch ports Port Identity sees the devices' next hops on (beyond.js).
   * Best effort: without it a gateway is drawn without its port.
   */
  async loadHopSightings(states) {
    const ips = [...new Set(states.flatMap((s) => (s.wan?.routes || []).map((r) => r.nextHop)))];
    if (!ips.length) return [];
    try {
      return await getPrisma().portClient.findMany({
        where: { ip: { in: ips }, state: { not: 'gone' } },
        select: { deviceId: true, port: true, ip: true },
      });
    } catch (error) {
      logger.warn(`Network Map: next-hop ports unavailable: ${error.message}`);
      return [];
    }
  }

  /**
   * The VLAN overlay's edge input (vlan-edge.js): wired-client sightings
   * grouped by (switch, port, VLAN), the watched devices live on a switch,
   * which switches Port Identity has read, and where the MACs of devices
   * whose VLANs may be inferred (APs, watched devices, LLDP neighbors) were
   * learned (vlan-inference.js). Best effort: the map still draws without it.
   */
  async loadVlanEdge({ devices = [], links = [] } = {}) {
    const prisma = getPrisma();
    const macs = [...new Set([
      ...devices.filter((d) => d.type === 'access_point' || d.type === WATCHED_TYPE).map((d) => d.macAddress),
      ...links.map((l) => l.remoteMac),
    ].map(normalizeMac).filter(Boolean))];
    try {
      const [groups, reads, located, sightings] = await Promise.all([
        prisma.portClient.groupBy({
          by: ['deviceId', 'port', 'vlan'],
          where: { state: { not: 'gone' } },
          _count: { _all: true },
        }),
        prisma.portReadState.findMany({ where: { lastSuccessAt: { not: null } }, select: { deviceId: true } }),
        watchedDeviceService.locations(),
        macs.length
          ? prisma.portClient.findMany({
            where: { mac: { in: macs }, state: { not: 'gone' } },
            select: {
              deviceId: true, port: true, mac: true, vlan: true,
            },
          })
          : [],
      ]);
      const names = located.size
        ? new Map((await prisma.device.findMany({ where: { id: { in: [...located.keys()] } }, select: { id: true, name: true } }))
          .map((d) => [d.id, d.name]))
        : new Map();
      return {
        clients: groups.map((g) => ({
          deviceId: g.deviceId, port: g.port, vlan: g.vlan, count: g._count._all,
        })),
        clientReads: new Set(reads.map((r) => r.deviceId)),
        sightings,
        watched: [...located].filter(([, l]) => l.live).map(([id, l]) => ({
          id, name: names.get(id) || id, switchId: l.switchId, port: l.port, vlan: l.vlan,
        })),
      };
    } catch (error) {
      logger.warn(`Network Map: VLAN edge data unavailable: ${error.message}`);
      return {};
    }
  }

  /** One device's neighbors (current and recently gone), with far ends resolved. */
  async getDeviceNeighbors(deviceId) {
    const prisma = getPrisma();
    const [devices, links, states, discovered] = await Promise.all([
      prisma.device.findMany({ select: DEVICE_FIELDS }),
      prisma.deviceLink.findMany({
        where: { deviceId },
        orderBy: [{ active: 'desc' }, { localPort: 'asc' }],
      }),
      prisma.deviceTopologyState.findMany(),
      this.loadDiscovered(),
    ]);
    const resolver = buildResolver(devices, states, discovered);
    const byId = new Map(devices.map((d) => [d.id, d]));
    const state = states.find((s) => s.deviceId === deviceId) || null;
    return {
      state,
      links: links.map((link) => {
        const remoteId = resolver.device(link);
        const remote = remoteId && remoteId !== deviceId ? byId.get(remoteId) : null;
        const disc = remote ? null : resolver.discovered(link);
        return {
          ...link,
          remoteDevice: remote ? { id: remote.id, name: remote.name, type: remote.type } : null,
          discovered: disc ? discoveredSummary(disc) : null,
        };
      }),
    };
  }

  async getChanges({ since = null, deviceId = null, limit = 100 } = {}) {
    const where = {};
    if (since) where.occurredAt = { gte: since };
    if (deviceId) where.deviceId = deviceId;
    return getPrisma().topologyChange.findMany({
      where,
      orderBy: { occurredAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 500),
      include: { device: { select: { id: true, name: true, location: true } } },
    });
  }

  validScope(scope) {
    return typeof scope === 'string' && SCOPE_RE.test(scope);
  }

  async getLayout(scope) {
    const row = await getPrisma().mapLayout.findUnique({ where: { scope } });
    return row || { scope, positions: {}, updatedBy: null, updatedAt: null };
  }

  /** Replace a scope's saved positions. Keeps only finite {x, y} pairs. */
  async saveLayout(scope, positions, userId) {
    const clean = {};
    for (const [key, pos] of Object.entries(positions || {}).slice(0, MAX_LAYOUT_NODES)) {
      if (typeof key !== 'string' || key.length > 300) continue;
      const x = Number(pos?.x);
      const y = Number(pos?.y);
      if (Number.isFinite(x) && Number.isFinite(y)) clean[key] = { x: Math.round(x), y: Math.round(y) };
    }
    return getPrisma().mapLayout.upsert({
      where: { scope },
      create: { scope, positions: clean, updatedBy: userId || null },
      update: { positions: clean, updatedBy: userId || null },
    });
  }

  /** Create (no id) or replace a cloud drawn by hand. One line per node. */
  async saveCloud(id, { name, kind, links }, userId) {
    const byNode = new Map(links.map((l) => [l.node, { node: l.node, label: l.label?.trim() || null }]));
    const data = {
      name: name.trim(), kind, links: [...byNode.values()], updatedBy: userId || null,
    };
    if (!id) return getPrisma().mapCloud.create({ data });
    return getPrisma().mapCloud.update({ where: { id }, data });
  }

  async deleteCloud(id) {
    return getPrisma().mapCloud.delete({ where: { id } });
  }
}

module.exports = new TopologyService();
module.exports.TopologySkip = TopologySkip;
