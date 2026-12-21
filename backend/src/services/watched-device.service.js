/**
 * Watched devices (Device.type 'endpoint': printers, IoT devices, servers...)
 * and what the rest of NetHelper already knows about them. A watched device is
 * only pinged; everything here is read from data other features collect:
 *
 *  - where it is plugged in: the newest Port Identity sighting of its MAC
 *    (connectedTo / connections), and the reverse, which sightings are watched
 *    devices (watchedByMac);
 *  - its address: when Port Identity's ARP data or a discovery scan shows the
 *    MAC on another IP, the watched address follows it (followFromPortClients,
 *    followFromScan), so a DHCP device that moved doesn't just read offline;
 *  - its MAC, when it was added without one (a host on another subnet, which
 *    a discovery scan sees without a MAC): the one MAC a switch sees on its
 *    IP right now (macsByIp, learnMacs);
 *  - when it moves to another switch port: each Port Identity collection
 *    compares where every watched device was before and after the read
 *    (locations, recordMoves; event `connection.moved`).
 *
 * Nothing here contacts a device.
 */
const { getPrisma } = require('../config/database');
const { normalizeMac, macVariants } = require('../utils/device-key');
const { normalizePortName } = require('./topology/neighbor');
const { effectiveStatus } = require('../utils/device-status');
const deviceEvents = require('./device-events.service');
const { WATCHED_TYPE } = require('../constants/watched-devices');
const logger = require('../utils/logger');

const live = (row) => row.state !== 'gone';
const seenAt = (row) => new Date(row.goneAt || row.lastSeen).getTime();

/** The sighting that says where a MAC is: the newest live one, else the newest gone one. */
function bestSighting(rows) {
  const pick = (list) => list.reduce((best, r) => (!best || new Date(r.lastSeen) > new Date(best.lastSeen) ? r : best), null);
  return pick(rows.filter(live)) || rows.reduce((best, r) => (!best || seenAt(r) > seenAt(best) ? r : best), null);
}

function sightingView(row) {
  return {
    deviceId: row.device.id,
    deviceName: row.device.name,
    port: row.port,
    portLabel: row.portLabel,
    vlan: row.vlan,
    state: row.state,
    lastSeen: row.lastSeen,
    goneAt: row.goneAt,
    goneReason: row.goneReason,
  };
}

/** Map normalized MAC -> its best sighting row (with the switch's id and name). */
async function sightingsByMac(macs) {
  const wanted = [...new Set(macs.map(normalizeMac).filter(Boolean))];
  if (!wanted.length) return new Map();
  const rows = await getPrisma().portClient.findMany({
    where: { mac: { in: wanted } },
    include: { device: { select: { id: true, name: true } } },
  });
  const grouped = new Map();
  for (const row of rows) {
    if (!grouped.has(row.mac)) grouped.set(row.mac, []);
    grouped.get(row.mac).push(row);
  }
  return new Map([...grouped].map(([mac, list]) => [mac, bestSighting(list)]));
}

/**
 * Where Port Identity last saw this device's MAC: the switch and port, with
 * the port's PoE state, note label and pinned device. null when it has no MAC or was never
 * seen on a switch port (a Wi-Fi device, or a switch nothing reads).
 */
async function connectedTo(device) {
  const mac = normalizeMac(device?.macAddress);
  if (!mac) return null;
  const row = (await sightingsByMac([mac])).get(mac);
  if (!row) return null;
  const prisma = getPrisma();
  const [states, note] = await Promise.all([
    prisma.portReadState.findMany({ where: { deviceId: row.deviceId }, select: { portSummary: true, readAt: true } }),
    prisma.portNote.findFirst({ where: { deviceId: row.deviceId, port: normalizePortName(row.port) }, select: { label: true, location: true, expectedMac: true } }),
  ]);
  // Newest summary wins per port, as in the Ports view.
  let summary = null;
  for (const s of [...states].sort((a, b) => (a.readAt || 0) - (b.readAt || 0))) {
    const entry = s.portSummary?.[row.port];
    if (entry) summary = { ...summary, ...entry };
  }
  return {
    ...sightingView(row),
    ip: row.ip,
    hostname: row.hostname,
    vendor: row.vendor,
    lldp: row.lldp,
    poe: summary?.poe ?? null,
    linkUp: summary?.linkUp ?? null,
    description: summary?.description ?? null,
    noteLabel: note?.label || null,
    noteLocation: note?.location || null,
    // The port's pinned device (a note's expectedMac, port.expected-client):
    // pinned = this device is the one the port expects.
    expectedMac: note?.expectedMac || null,
    pinned: Boolean(note?.expectedMac) && normalizeMac(note.expectedMac) === mac,
  };
}

/** For a list of devices: Map device id -> the short "connected to" of each one that has a sighting. */
async function connections(devices) {
  const byMac = await sightingsByMac(devices.map((d) => d.macAddress));
  const out = new Map();
  for (const device of devices) {
    const row = byMac.get(normalizeMac(device.macAddress));
    if (row) out.set(device.id, sightingView(row));
  }
  return out;
}

/** Map normalized MAC -> { id, name, status } of the watched device with that MAC. */
async function watchedByMac(macs) {
  const wanted = new Set(macs.map(normalizeMac).filter(Boolean));
  if (!wanted.size) return new Map();
  const rows = await getPrisma().device.findMany({
    where: { type: WATCHED_TYPE, macAddress: { not: null } },
    select: { id: true, name: true, macAddress: true, pingStatus: true, checkStatus: true, cloudStatus: true, managementMode: true },
  });
  const out = new Map();
  for (const d of rows) {
    const mac = normalizeMac(d.macAddress);
    if (wanted.has(mac)) out.set(mac, { id: d.id, name: d.name, status: effectiveStatus(d) });
  }
  return out;
}

/**
 * Move watched devices to the address their MAC now has.
 * @param {Map<string, Set<string>>} addresses - normalized MAC -> the IPs it was seen with
 * @param {string} source - 'port-identity' | 'discovery' (recorded on the event)
 *
 * Deliberately narrow. The address changes only when the MAC was seen with
 * exactly one IP (a multi-homed server, or a MAC a router answers for, is
 * left alone), that IP differs from the stored one, and no other device in
 * the inventory has it. Records `address.changed` ({ previous, address }).
 * Never throws.
 * @returns {Promise<number>} how many addresses changed
 */
async function followAddresses(addresses, source) {
  let changed = 0;
  try {
    if (!addresses?.size) return 0;
    const prisma = getPrisma();
    const watched = await prisma.device.findMany({
      where: { type: WATCHED_TYPE, macAddress: { not: null } },
      select: { id: true, name: true, macAddress: true, ipAddress: true },
    });
    for (const device of watched) {
      const ips = addresses.get(normalizeMac(device.macAddress));
      if (!ips || ips.size !== 1) continue;
      const [address] = ips;
      if (!address || address === device.ipAddress) continue;
      try {
        const holder = await prisma.device.findFirst({ where: { ipAddress: address, id: { not: device.id } }, select: { id: true } });
        if (holder) continue;
        await prisma.device.update({ where: { id: device.id }, data: { ipAddress: address } });
        await deviceEvents.record(device, { type: 'address.changed', data: { previous: device.ipAddress, address, via: source } }, source);
        logger.info(`Watched device ${device.name}: address ${device.ipAddress || 'none'} -> ${address} (${source})`);
        changed += 1;
      } catch (error) {
        // One device (deleted meanwhile, say) must not stop the others.
        logger.warn(`Could not move watched device ${device.name} to ${address}: ${error.message}`);
      }
    }
  } catch (error) {
    logger.warn(`Could not follow watched-device addresses (${source}): ${error.message}`);
  }
  return changed;
}

/**
 * After a Port Identity collection: follow the IPs of the MACs switches see
 * right now. `live` (Map MAC -> IP, from this run's ARP entries on switches
 * whose MAC table still has the MAC) wins over the sightings' IPs, so a read
 * of the VLAN's router alone moves the address, and a stale IP kept on a
 * sighting doesn't make it ambiguous.
 */
async function followFromPortClients(live = new Map()) {
  try {
    const prisma = getPrisma();
    const watched = await prisma.device.findMany({
      where: { type: WATCHED_TYPE, macAddress: { not: null } },
      select: { macAddress: true },
    });
    const macs = [...new Set(watched.map((d) => normalizeMac(d.macAddress)).filter(Boolean))];
    if (!macs.length) return 0;
    const rows = await prisma.portClient.findMany({
      where: { mac: { in: macs }, state: 'present', ip: { not: null } },
      select: { mac: true, ip: true },
    });
    const grouped = groupAddresses(rows.map((r) => [r.mac, r.ip]));
    for (const mac of macs) if (live.has(mac)) grouped.set(mac, new Set([live.get(mac)]));
    return followAddresses(grouped, 'port-identity');
  } catch (error) {
    logger.warn(`Could not follow watched-device addresses (port-identity): ${error.message}`);
    return 0;
  }
}

/** After a discovery scan: follow the IPs its hosts answered on ([{ macAddress, ipAddress }]). */
function followFromScan(hosts) {
  return followAddresses(groupAddresses([...hosts].map((h) => [normalizeMac(h.macAddress), h.ipAddress])), 'discovery');
}

/**
 * Every MAC switches see on these IPs right now (present sightings): Map
 * ip -> Set of normalized MACs. Discovery tells "one MAC" from "several".
 */
async function macCandidatesByIp(ips) {
  const wanted = [...new Set((ips || []).filter((ip) => ip && ip !== '0.0.0.0'))];
  if (!wanted.length) return new Map();
  const rows = await getPrisma().portClient.findMany({
    where: { ip: { in: wanted }, state: 'present' },
    select: { ip: true, mac: true },
  });
  const seen = new Map();
  for (const r of rows) {
    const mac = normalizeMac(r.mac);
    if (!mac) continue;
    if (!seen.has(r.ip)) seen.set(r.ip, new Set());
    seen.get(r.ip).add(mac);
  }
  return seen;
}

/**
 * MACs switches see on these IPs right now: Map ip -> MAC, only for an IP
 * that exactly one present sighting MAC has (an IP several MACs answer for,
 * e.g. a stale ARP entry beside a new lease, is left out).
 */
async function macsByIp(ips) {
  const seen = await macCandidatesByIp(ips);
  return new Map([...seen].filter(([, macs]) => macs.size === 1).map(([ip, macs]) => [ip, [...macs][0]]));
}

/**
 * Give watched devices that have no MAC the one a switch sees on their IP
 * (macsByIp), unless another device already has that MAC. Without a MAC a
 * watched device gets no "Connected to", no address following and no move
 * events. `deviceIds` limits it to those devices. Never throws.
 * @returns {Promise<number>} how many devices got a MAC
 */
async function learnMacs(deviceIds = null) {
  let learned = 0;
  try {
    const prisma = getPrisma();
    const devices = await prisma.device.findMany({
      where: { type: WATCHED_TYPE, macAddress: null, ipAddress: { not: null }, ...(deviceIds && { id: { in: deviceIds } }) },
      select: { id: true, name: true, ipAddress: true },
    });
    if (!devices.length) return 0;
    const byIp = await macsByIp(devices.map((d) => d.ipAddress));
    for (const device of devices) {
      const mac = byIp.get(device.ipAddress);
      if (!mac) continue;
      try {
        const holder = await prisma.device.findFirst({
          where: { id: { not: device.id }, macAddress: { in: macVariants(mac), mode: 'insensitive' } },
          select: { id: true },
        });
        if (holder) continue;
        await prisma.device.update({ where: { id: device.id }, data: { macAddress: mac } });
        logger.info(`Watched device ${device.name}: MAC ${mac} from Port Identity (seen on ${device.ipAddress})`);
        learned += 1;
      } catch (error) {
        logger.warn(`Could not give watched device ${device.name} the MAC ${mac}: ${error.message}`);
      }
    }
  } catch (error) {
    logger.warn(`Could not learn watched-device MACs: ${error.message}`);
  }
  return learned;
}

const placeName = (at) => `${at.switchName} ${at.port}`;

/**
 * The device's newest port move (`connection.moved`), for the device page's
 * "Moved here from ..." line: { at, from, to } with from/to = { switchId,
 * switchName, port, vlan }. null when it never moved. The caller decides
 * whether `to` is still where the device is.
 */
async function lastMove(device) {
  if (!device?.id) return null;
  const event = await getPrisma().deviceEvent.findFirst({
    where: { deviceId: device.id, type: 'connection.moved' },
    orderBy: { occurredAt: 'desc' },
    select: { occurredAt: true, data: true },
  });
  if (!event?.data?.from || !event.data.to) return null;
  return { at: event.occurredAt, from: event.data.from, to: event.data.to };
}

/**
 * Where each watched device with a MAC is: Map device id -> { switchId,
 * switchName, port, vlan, live } from its best sighting (the newest live
 * one, else the newest gone one).
 */
async function locations() {
  const devices = await getPrisma().device.findMany({
    where: { type: WATCHED_TYPE, macAddress: { not: null } },
    select: { id: true, macAddress: true },
  });
  const byMac = await sightingsByMac(devices.map((d) => d.macAddress));
  const out = new Map();
  for (const d of devices) {
    const row = byMac.get(normalizeMac(d.macAddress));
    if (row) out.set(d.id, { switchId: row.device.id, switchName: row.device.name, port: row.port, vlan: row.vlan, live: live(row) });
  }
  return out;
}

/**
 * After a Port Identity collection: record `connection.moved` for each
 * watched device now live on another switch port than before the read
 * (`before` = locations() taken before it). A device seen for the first time
 * is not a move. data: { previous: 'Switch port', from, to } with
 * from/to = { switchId, switchName, port, vlan }. Never throws.
 * @param moved  optional Set, given the ids of the devices that moved
 * @returns {Promise<number>} how many moves were recorded
 */
async function recordMoves(before, moved = null) {
  let moves = 0;
  try {
    if (!before?.size) return 0;
    const after = await locations();
    const names = await getPrisma().device.findMany({
      where: { id: { in: [...after.keys()] } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(names.map((d) => [d.id, d.name]));
    for (const [id, now] of after) {
      const was = before.get(id);
      if (!was || !now.live) continue;
      if (was.switchId === now.switchId && normalizePortName(was.port) === normalizePortName(now.port)) continue;
      const strip = ({ live: _live, ...at }) => at;
      const device = { id, name: nameOf.get(id) };
      await deviceEvents.record(device, {
        type: 'connection.moved',
        data: { previous: placeName(was), from: strip(was), to: strip(now) },
      }, 'port-identity');
      logger.info(`Watched device ${device.name}: moved from ${placeName(was)} to ${placeName(now)}`);
      moved?.add(id);
      moves += 1;
    }
  } catch (error) {
    logger.warn(`Could not record watched-device moves: ${error.message}`);
  }
  return moves;
}

/**
 * After a read of some switches: the watched devices whose address is worth
 * looking for on every switch (their router may be one that wasn't read).
 * A device qualifies when its best sighting is live on one of `switchIds`
 * and either has no IP while the device moved in this run (`movedIds`) or
 * doesn't answer ping, or has the device's own address and that doesn't
 * answer (a router's stale ARP entry kept it).
 * Never throws.
 * @returns {Promise<string[]>} device names
 */
async function addressesWanted(switchIds, movedIds = new Set()) {
  try {
    if (!switchIds?.length) return [];
    const devices = await getPrisma().device.findMany({
      where: { type: WATCHED_TYPE, macAddress: { not: null } },
      select: { id: true, name: true, macAddress: true, ipAddress: true, pingStatus: true },
    });
    const byMac = await sightingsByMac(devices.map((d) => d.macAddress));
    const read = new Set(switchIds);
    return devices.filter((d) => {
      const row = byMac.get(normalizeMac(d.macAddress));
      if (!row || !live(row) || !read.has(row.device.id)) return false;
      const answers = d.pingStatus === 'online';
      if (!row.ip) return movedIds.has(d.id) || !answers;
      return row.ip === d.ipAddress && !answers;
    }).map((d) => d.name);
  } catch (error) {
    logger.warn(`Could not check watched-device addresses: ${error.message}`);
    return [];
  }
}

function groupAddresses(pairs) {
  const out = new Map();
  for (const [mac, ip] of pairs) {
    if (!mac || !ip) continue;
    if (!out.has(mac)) out.set(mac, new Set());
    out.get(mac).add(ip);
  }
  return out;
}

module.exports = {
  connectedTo, connections, watchedByMac, followAddresses, followFromPortClients, followFromScan, bestSighting, groupAddresses,
  macsByIp, macCandidatesByIp, learnMacs, locations, recordMoves, lastMove, addressesWanted,
};
