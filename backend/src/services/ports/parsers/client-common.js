/**
 * Port Identity: helpers shared by the CLI/XML client-table parsers
 * (aos-s-clients.js, ios-clients.js, junos-clients.js). Pure.
 *
 * Every platform parser returns the same shape as the AOS-CX reader:
 *   {
 *     observations: [{ port, mac, vlan, sources: ['mac-table'] }],   one per (port, MAC)
 *     infraPorts:   Set<port key>      ports the switch itself flags as infrastructure
 *     arp:          [{ ip, mac, port }]
 *     ifaces:       { ports: Map<key, { port, type 'system'|'lag', linkUp, adminUp, description, native }>,
 *                     lagOf: Map<member key, lag name> } | null when no interface table was read
 *     poe:          Map<port key, { status, pdClass, powerW }>
 *     bindings:     [{ mac, ip, vlan, port }]    DHCP snooping
 *   }
 */

const { normalizePortName } = require('../../topology/neighbor');

// What a CLI answers when it does not know or allow a command.
const CLI_ERROR = /^\s*(?:%\s*)?(?:invalid input|incomplete command|ambiguous (?:input|command)|unknown command|syntax error|error:|unrecognized command|authorization failed|not authorized|command authorization failed|% ?access denied)/im;

/** True when the output is empty or only a CLI error ("Invalid input: …", "% Invalid input detected…"). */
function isCliError(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  // An error is short; a real table that happens to contain the word is not.
  return t.split('\n').length <= 4 && CLI_ERROR.test(t);
}

/**
 * Rows of a table with a dashed ruler under its header:
 *   "  ----- ---------- ------"  ->  one column per dash run.
 * A cell runs from its column's start to the next column's start, so a value
 * wider than its ruler is still read. Rows end at the first blank line.
 * @returns {string[][]} cells per row, trimmed; [] when there is no ruler
 */
function rulerRows(text, { minColumns = 2 } = {}) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const at = lines.findIndex((l) => /^[\s\-+|]*-{2,}[\s\-+|]*$/.test(l) && (l.match(/-+/g) || []).length >= minColumns);
  if (at < 0) return [];
  const starts = [];
  const re = /-+/g;
  let m;
  while ((m = re.exec(lines[at]))) starts.push(m.index);
  const rows = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.trim()) break;
    rows.push(starts.map((start, i) => line.slice(start, i + 1 < starts.length ? starts[i + 1] : undefined)
      .replace(/[|+]/g, ' ').trim()));
  }
  return rows;
}

/**
 * MAC-table entries -> observations, one per (port, MAC). A MAC learned in
 * several VLANs keeps the port's untagged VLAN when that is one of them,
 * else the lowest.
 * @param entries  [{ port, mac, vlan }]
 * @param ifaces   the parser's ifaces, or null
 */
function toObservations(entries, ifaces = null) {
  const byKey = new Map();
  for (const e of entries) {
    const k = `${normalizePortName(e.port)}|${e.mac}`;
    if (!byKey.has(k)) byKey.set(k, { port: e.port, mac: e.mac, vlans: [] });
    if (Number.isInteger(e.vlan)) byKey.get(k).vlans.push(e.vlan);
  }
  return [...byKey.values()].map((o) => {
    const native = ifaces?.ports.get(normalizePortName(o.port))?.native;
    const vlans = [...new Set(o.vlans)].sort((a, b) => a - b);
    return {
      port: o.port, mac: o.mac, vlan: vlans.includes(native) ? native : (vlans[0] ?? null), sources: ['mac-table'],
    };
  });
}

/** One PoE status vocabulary for every platform (AOS-CX's own words). */
function poeStatus(word) {
  const w = String(word || '').trim().toLowerCase();
  if (!w || w === '-' || w === 'n/a') return null;
  if (/^(delivering|on)$/.test(w)) return 'delivering';
  if (/^(searching|off|detecting)$/.test(w)) return 'searching';
  if (/^(disabled|admin|never)/.test(w)) return 'disabled';
  if (/fault|deny|denied|error|overload|short|bad|err-disable/.test(w)) return 'fault';
  return w;
}

const watts = (text) => {
  const m = /(\d+(?:\.\d+)?)/.exec(String(text || ''));
  return m ? Math.round(Number(m[1]) * 100) / 100 : null;
};

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

module.exports = {
  isCliError, rulerRows, toObservations, poeStatus, watts, IPV4,
};
