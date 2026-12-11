/**
 * The `port.expected-client` alert: a port whose note pins an expected device
 * (PortNote.expectedMac, the Ports tab's "Expected device") and that device
 * isn't on it. One alert per port, from stored data only:
 *
 *  - after each Port Identity collection, for the switches read successfully
 *    (port-client.service.js collectAll, after moves are worked out);
 *  - when a note changes (port-view.service.js), clear only: a port whose pin
 *    was removed or now names a device that is there resolves at once, and
 *    saving a pin never opens an alert before the next read.
 *
 * Client aging already rides out a quiet client (`unconfirmed` counts as
 * there), so one read is enough. The alert says which case it is (`data.case`):
 * `moved` (live on another port), `replaced` (other devices on the port
 * instead), or `missing`.
 *
 * Nothing here contacts a device. Never throws.
 */

const { getPrisma } = require('../../config/database');
const alertService = require('../alert.service');
const logger = require('../../utils/logger');

const RULE = 'port.expected-client';
const LIVE = { not: 'gone' };
const MAX_OTHERS = 3;

const live = (row) => row.state !== 'gone';
const newest = (a, b) => new Date(b.lastSeen) - new Date(a.lastSeen);

/** Per device, its stored port summaries merged oldest read first (newest wins per port). */
function mergeSummaries(rows) {
  const out = new Map();
  for (const row of [...rows].sort((a, b) => new Date(a.readAt || 0) - new Date(b.readAt || 0))) {
    if (!out.has(row.deviceId)) out.set(row.deviceId, {});
    const merged = out.get(row.deviceId);
    for (const [key, value] of Object.entries(row.portSummary || {})) merged[key] = { ...merged[key], ...value };
  }
  return out;
}

const clientText = (c) => {
  const name = c.hostname || c.vendor;
  return name ? `${name} (${c.mac})` : c.mac;
};

/**
 * What one pinned port looks like now: null when the expected device is
 * there, else the alert's case and its details.
 */
function assess(note, { sightings, others }) {
  const mine = sightings.filter((s) => s.mac === note.expectedMac);
  if (mine.some((s) => live(s) && s.deviceId === note.deviceId && s.port === note.port)) return null;
  const elsewhere = mine.filter((s) => live(s)).sort(newest)[0] || null;
  const here = mine.filter((s) => s.deviceId === note.deviceId && s.port === note.port).sort(newest)[0] || null;
  const instead = others.filter((c) => c.deviceId === note.deviceId && c.port === note.port && c.mac !== note.expectedMac);
  const hostname = [elsewhere, here, ...mine.sort(newest)].find((s) => s?.hostname)?.hostname || null;
  const kind = elsewhere ? 'moved' : instead.length ? 'replaced' : 'missing';
  return {
    case: kind,
    hostname,
    lastSeenHere: here ? (here.goneAt || here.lastSeen) : null,
    elsewhere,
    instead: instead.slice(0, MAX_OTHERS),
    insteadCount: instead.length,
  };
}

function describe(note, found, {
  deviceName, portText, who, linkUp, names,
}) {
  const where = `${portText} on ${deviceName}`;
  const whoMac = who === note.expectedMac ? who : `${who} (${note.expectedMac})`;
  if (found.case === 'moved') {
    const e = found.elsewhere;
    const to = `${names.get(e.deviceId) || 'another switch'} port ${e.portLabel || e.port}`;
    return {
      title: `${who} has moved off ${where}`,
      message: `${whoMac}, expected on ${where}, is now on ${to}.`,
    };
  }
  const since = found.lastSeenHere ? ` It was last seen there ${new Date(found.lastSeenHere).toISOString()}.` : ' It hasn\'t been seen there.';
  if (found.case === 'replaced') {
    const more = found.insteadCount > found.instead.length ? ` and ${found.insteadCount - found.instead.length} more` : '';
    return {
      title: `${who} missing from ${where}`,
      message: `${where} has ${found.instead.map(clientText).join(', ')}${more} instead of ${whoMac}.${since}`,
    };
  }
  const down = linkUp === false ? ' The port\'s link is down.' : '';
  return {
    title: `${who} missing from ${where}`,
    message: `${whoMac} isn't on ${where}.${down}${since}`,
  };
}

/**
 * @param {string[]} deviceIds switches to check
 * @param {{ raise?: boolean }} [options] raise false: only clear (a note changed)
 * @returns {Promise<{ missing: number }|null>} null on failure
 */
async function reconcile(deviceIds, { raise = true } = {}) {
  const ids = [...new Set((deviceIds || []).filter(Boolean))];
  if (!ids.length) return { missing: 0 };
  try {
    const prisma = getPrisma();
    const [notes, open] = await Promise.all([
      prisma.portNote.findMany({
        where: { deviceId: { in: ids }, expectedMac: { not: null } },
        select: {
          deviceId: true, port: true, portLabel: true, label: true, expectedMac: true,
        },
      }),
      prisma.alert.findMany({
        where: { rule: RULE, deviceId: { in: ids }, status: { not: 'resolved' } },
        select: { deviceId: true, port: true, data: true },
      }),
    ]);
    // Only switches with a pin or an open alert need anything.
    const touched = [...new Set([...notes.map((n) => n.deviceId), ...open.map((a) => a.deviceId)])];
    if (!touched.length) return { missing: 0 };

    const macs = [...new Set(notes.map((n) => n.expectedMac))];
    const [sightings, others, states] = notes.length ? await Promise.all([
      prisma.portClient.findMany({
        where: { mac: { in: macs } },
        select: {
          deviceId: true, port: true, portLabel: true, mac: true, state: true, hostname: true, lastSeen: true, goneAt: true,
        },
      }),
      prisma.portClient.findMany({
        where: { state: LIVE, OR: notes.map((n) => ({ deviceId: n.deviceId, port: n.port })) },
        select: {
          deviceId: true, port: true, mac: true, vendor: true, hostname: true,
        },
      }),
      prisma.portReadState.findMany({
        where: { deviceId: { in: touched } },
        select: { deviceId: true, readAt: true, portSummary: true },
      }),
    ]) : [[], [], []];

    const deviceIdsNamed = new Set([...touched, ...sightings.map((s) => s.deviceId)]);
    const [devices, watched] = await Promise.all([
      prisma.device.findMany({ where: { id: { in: [...deviceIdsNamed] } }, select: { id: true, name: true } }),
      macs.length ? require('../watched-device.service').watchedByMac(macs).catch(() => new Map()) : new Map(),
    ]);
    const names = new Map(devices.map((d) => [d.id, d.name]));
    const summaries = mergeSummaries(states);
    const openAt = new Map(open.map((a) => [`${a.deviceId}|${a.port}`, a.data || {}]));

    let missing = 0;
    for (const deviceId of touched) {
      const keep = [];
      const deviceName = names.get(deviceId) || 'a switch';
      for (const note of notes.filter((n) => n.deviceId === deviceId)) {
        const found = assess(note, { sightings, others });
        if (!found) continue;
        missing += 1;
        const current = openAt.get(`${deviceId}|${note.port}`);
        // The open alert is about another device (the pin changed): it goes,
        // and the next read opens one for the device pinned now.
        const sameDevice = !current || current.expectedMac === note.expectedMac;
        if (!raise) {
          if (current && sameDevice) keep.push(note.port);
          continue;
        }
        if (!sameDevice) await alertService.clear(RULE, { subjectKey: deviceId, port: note.port });
        keep.push(note.port);
        const summary = summaries.get(deviceId)?.[note.port] || {};
        const portLabel = summary.label || note.portLabel || note.port;
        const portText = `port ${portLabel}${note.label ? ` (${note.label})` : ''}`;
        const who = watched.get(note.expectedMac)?.name || found.hostname || note.expectedMac;
        const { title, message } = describe(note, found, {
          deviceName, portText, who, linkUp: summary.linkUp, names,
        });
        await alertService.raise(RULE, {
          subjectKey: deviceId,
          deviceId,
          port: note.port,
          title,
          message,
          data: {
            case: found.case,
            port: portLabel,
            expectedMac: note.expectedMac,
            ...(found.case === 'moved' && {
              movedTo: { deviceId: found.elsewhere.deviceId, port: found.elsewhere.portLabel || found.elsewhere.port },
            }),
            ...(found.case === 'replaced' && { instead: found.instead.map((c) => c.mac) }),
          },
        }, { bump: Boolean(current && sameDevice && current.case !== found.case) }); // new case: new text
      }
      await alertService.clearPortsExcept(RULE, deviceId, keep);
    }
    return { missing };
  } catch (error) {
    logger.warn(`port-clients: expected-device alerts failed: ${error.message}`);
    return null;
  }
}

/** Collection turned off or its data purged: no read will clear these, so clear them now. */
async function clearAll() {
  await alertService.clearExcept(RULE, []);
}

module.exports = {
  reconcile, clearAll, assess, RULE,
};
