/**
 * Network Map VLAN overlay: Cisco IOS / IOS-XE VLAN membership over the CLI,
 * read in the same SSH session as the switch's neighbors.
 *
 *   show interfaces status      Port, Name, Status, Vlan (number | trunk | routed | unassigned), …
 *   show interfaces trunk       "Port  Mode  Encapsulation  Status  Native vlan" and
 *                               "Port  Vlans allowed on trunk" (lists wrap onto indented lines)
 *   show vlan brief             "10   Users   active   Gi0/5, Gi0/6"
 *   show ip interface brief     "Vlan10   10.1.10.1   YES NVRAM  up   up"
 *
 * Checked against a live 3560E (IOS 15.0(1)SE2, 2026-11-30; captures in
 * tests/fixtures/ios-live/): a trunk whose native VLAN is not allowed, and
 * shut SVIs that still hold an address, both seen there. IOS lists a port as
 * `trunk` only while it trunks: a configured trunk that is down shows its
 * access VLAN, so the overlay may read it as an access port until it is up
 * (down ports carry no neighbor, so no map link depends on them).
 */

const { normalizePortName } = require('../neighbor');
const { makeVlanSnapshot } = require('../vlan-membership');

const IOS_ERROR = /^\s*% ?(Invalid|Incomplete|Ambiguous|Unknown)/m;
const isError = (text) => typeof text !== 'string' || !text.trim() || IOS_ERROR.test(text);
const lines = (text) => String(text || '').replace(/\r/g, '').split('\n');
const PORT = /^(?:gi|fa|te|tw|fi|twe|fo|hu|eth|po)\d+(?:\/\d+)*$/;

// The token-ring/FDDI defaults every Catalyst lists and nothing uses.
const LEGACY_DEFAULTS = new Set([1002, 1003, 1004, 1005]);

/** "1,10,20-22" → [1, 10, 20, 21, 22]; "none" → []. */
function expandList(text) {
  const out = [];
  for (const part of String(text || '').split(',')) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (!m) continue;
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    for (let n = from; n <= to && n <= 4094; n += 1) out.push(n);
  }
  return out;
}

/**
 * `show interfaces trunk`: per trunking port, its native VLAN and the
 * allowed list (first two sections only; the later ones say what is active
 * or forwarding, which is spanning tree's view, not the configuration).
 */
function parseTrunk(text) {
  const trunks = new Map();
  if (isError(text)) return trunks;
  let section = null;
  let last = null;
  for (const line of lines(text)) {
    if (/^Port\s+Mode\s+Encapsulation/.test(line)) { section = 'mode'; last = null; continue; }
    if (/^Port\s+Vlans allowed on trunk/.test(line)) { section = 'allowed'; last = null; continue; }
    if (/^Port\s+Vlans/.test(line)) { section = null; last = null; continue; }
    if (!section || !line.trim()) continue;
    const [first, ...rest] = line.trim().split(/\s+/);
    const key = normalizePortName(first);
    if (/^\s/.test(line) || !PORT.test(key)) {
      // A wrapped allowed list carries on on an indented line.
      if (section === 'allowed' && last && /^[\d,-]+$/.test(line.trim())) last.allowed += line.trim();
      continue;
    }
    const entry = trunks.get(key) || { port: first, native: null, allowed: '' };
    trunks.set(key, entry);
    if (section === 'mode') {
      const native = Number(rest[rest.length - 1]);
      entry.native = Number.isInteger(native) ? native : null;
      last = null;
    } else {
      entry.allowed = rest.join('');
      last = entry;
    }
  }
  return trunks;
}

/** `show vlan brief`: [{ id, name }], without the legacy 1002–1005 defaults. */
function parseVlanBrief(text) {
  if (isError(text)) return [];
  const vlans = [];
  for (const line of lines(text)) {
    const m = line.match(/^(\d{1,4})\s+(\S+)\s+(active|act\/\S+|suspended|sus\/\S+)/);
    if (!m) continue;
    const id = Number(m[1]);
    if (!LEGACY_DEFAULTS.has(id)) vlans.push({ id, name: m[2] });
  }
  return vlans;
}

/**
 * `show ip interface brief`: SVIs that have an address and are not shut
 * down. A switch keeps the address of a shut SVI in its config (the 3560E
 * had five), but it routes nothing there.
 */
function parseSvis(text) {
  if (isError(text)) return [];
  const routed = [];
  for (const line of lines(text)) {
    const m = line.match(/^Vlan(\d{1,4})\s+(\d{1,3}(?:\.\d{1,3}){3})\s+\S+\s+\S+\s+(.*?)\s*$/i);
    if (m && !/^administratively down/i.test(m[3])) routed.push({ vlan: Number(m[1]), ip: m[2] });
  }
  return routed;
}

/**
 * @param outputs { status, trunk, vlans, svis } raw command outputs
 * @returns {Object|null} a vlan-membership snapshot, or null
 * @throws when the interface status table could not be read
 */
function parseIosVlans(outputs = {}) {
  const { status } = outputs;
  if (isError(status)) throw new Error('show interfaces status did not answer');
  const all = lines(status);
  const header = all.find((l) => /^Port\s+Name\s+Status\s+Vlan/.test(l));
  if (!header) throw new Error('show interfaces status has no header line');
  const statusAt = header.indexOf('Status');
  const trunks = parseTrunk(outputs.trunk);

  const ports = [];
  for (const line of all) {
    const port = line.split(/\s+/)[0];
    const key = normalizePortName(port);
    if (line === header || !PORT.test(key)) continue;
    const vlan = line.slice(statusAt).trim().split(/\s+/)[1] || '';
    if (/^\d+$/.test(vlan)) {
      ports.push({ port, mode: 'access', untagged: Number(vlan) });
    } else if (vlan === 'routed') {
      ports.push({ port, mode: 'routed' });
    } else if (vlan === 'trunk') {
      const trunk = trunks.get(key);
      // Without its trunk row nothing is known about what it carries; leave it out.
      if (!trunk) continue;
      const allowed = expandList(trunk.allowed);
      const allTagged = allowed.length >= 4094;
      // A native VLAN left off the allowed list carries nothing untagged:
      // IOS drops those frames (the 3560E's uplink: native 1, VLAN 1 not allowed).
      const nativeCarried = trunk.native !== null && (allTagged || allowed.includes(trunk.native));
      ports.push({
        port,
        mode: 'trunk',
        untagged: nativeCarried ? trunk.native : null,
        untaggedKnown: trunk.native !== null,
        tagged: allTagged ? [] : allowed.filter((n) => n !== trunk.native),
        allTagged,
      });
    }
    // `unassigned` (a port-channel with no members) and anything else: no data.
  }

  return makeVlanSnapshot({ vlans: parseVlanBrief(outputs.vlans), ports, routed: parseSvis(outputs.svis) });
}

module.exports = {
  parseIosVlans, parseTrunk, parseVlanBrief, parseSvis, expandList,
};
