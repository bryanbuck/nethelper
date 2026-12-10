/**
 * Aruba AOS-S spanning tree per port (ports/stp.js shape), from
 * `show spanning-tree instance ist` read in the Port Identity session:
 * role and state on one line per port (the plain `show spanning-tree` table
 * has no role and wraps its Edge column onto the next line), plus the
 * instance's inconsistent-port lists. Checked on a 2930F (WC.16.11, MSTP)
 * on 2026-12-10 with a loop cable between two ports: a backup port, BPDU
 * protection disabling one, and Loop Guard holding one (fixtures in
 * tests/fixtures/aos-s-live/stp/).
 *
 *   Root Inconsistent Ports  :
 *   Loop Inconsistent Ports  : 6
 *   Port  Type      Cost      Priority Role       State        Bridge
 *   6     100/1000T  20000     128      Backup     Blocking     f40343-...
 *   6     100/1000T  Auto      128      Backup     BpduError                 (BPDU protection)
 *   6     100/1000T  20000     128      Backup     Inconsistent f40343-...   (Loop Guard)
 *
 * With spanning tree off the command answers "STP Enabled : No": nothing is
 * held. In RPVST mode there is no IST and the command errors: not read.
 */

const { addStp } = require('../stp');
const { isCliError } = require('./client-common');

const ROW = /^\s*(\S+)\s.*?\b(Root|Designated|Alternate|Backup|Disabled|Master)\s+(Forwarding|Blocking|Learning|Listening|Disabled|Inconsistent|BpduError|\S+)/;

/** "6", "6,8", "A1-A3", "Trk1" -> port names (ranges only for plain numbers). */
function portList(text) {
  const out = [];
  for (const part of String(text || '').split(',').map((p) => p.trim()).filter(Boolean)) {
    const range = /^(\D*)(\d+)-\1?(\d+)$/.exec(part);
    if (range) {
      for (let n = Number(range[2]); n <= Number(range[3]) && out.length < 1024; n += 1) out.push(`${range[1]}${n}`);
    } else out.push(part);
  }
  return out;
}

/**
 * @param {{ stp?: string }} outputs  `show spanning-tree instance ist`
 * @returns {Map|null} port key -> stp; null when the command didn't answer
 */
function parseAosSStp({ stp } = {}) {
  if (isCliError(stp)) return null;
  const text = String(stp).replace(/\r/g, '');
  const ports = new Map();
  if (/STP Enabled\s*:\s*No\b/i.test(text)) return ports;
  if (!/\bRole\b/.test(text)) return null;
  const listed = (label) => new Set(portList((new RegExp(`${label} Inconsistent Ports\\s*:\\s*(.*)`).exec(text) || [])[1]));
  const root = listed('Root');
  const loop = listed('Loop');
  for (const line of text.split('\n')) {
    const m = ROW.exec(line);
    if (!m) continue;
    const [, port, role, state] = m;
    const reasons = [];
    if (root.has(port)) reasons.push('Root Guard');
    if (loop.has(port)) reasons.push('Loop Guard');
    if (/^BpduError$/i.test(state)) reasons.push('BPDU Guard');
    addStp(ports, port, {
      state, role, reasons, instance: 'ist',
    });
  }
  return ports;
}

module.exports = { parseAosSStp };
