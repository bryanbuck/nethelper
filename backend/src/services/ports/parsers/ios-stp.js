/**
 * Cisco IOS / IOS-XE spanning tree per port (ports/stp.js shape), from three
 * show commands read in the Port Identity session. Checked on a Catalyst
 * 3560E (IOS 15.0(1)SE2, MST) on 2026-12-10 with a loop cable between two
 * ports: a backup port, Loop Guard holding one, and BPDU Guard err-disabling
 * one (fixtures in tests/fixtures/ios-live/stp/).
 *
 *   show spanning-tree        per instance (MST0, VLAN0010, ...):
 *     Interface  Role Sts Cost      Prio.Nbr Type
 *     Gi0/6      Back BLK 20000     128.6    P2p
 *     Gi0/6      Desg BKN*20000     128.6    P2p *LOOP_Inc      (BKN* runs into the cost)
 *   show spanning-tree inconsistentports
 *     MST0   GigabitEthernet0/6   Loop Inconsistent
 *   show interfaces status err-disabled
 *     Gi0/6                        err-disabled bpduguard
 *
 * BPDU Guard err-disables the port: it leaves spanning tree entirely
 * ("no spanning tree info available"), so only the err-disabled list names it.
 */

const { addStp, reasonFrom } = require('../stp');
const { isCliError } = require('./client-common');

const ROLES = {
  root: 'Root', desg: 'Designated', altn: 'Alternate', back: 'Backup', mstr: 'Master', disb: 'Disabled', bound: 'Boundary',
};
// Err-disable reasons that are spanning tree's doing.
const STP_ERRDISABLE = /^(bpduguard|bpdu-guard)$/i;

const INSTANCE = /^(MST\d+|VLAN\d+)\s*$/;
// Interface, role, state (BKN may carry "*" and touch the cost), the rest.
const ROW = /^(\S+)\s+(Root|Desg|Altn|Back|Mstr|Disb|Bound)\s+(FWD|BLK|LRN|LIS|LBK|DIS|BKN)\*?\s*(.*)$/i;

/**
 * @param {{ stp?: string, stpInconsistent?: string, errDisabled?: string }} outputs
 * @returns {Map|null} port key -> stp; null when `show spanning-tree` didn't answer
 */
function parseIosStp({ stp, stpInconsistent, errDisabled } = {}) {
  if (isCliError(stp)) return null;
  const ports = new Map();
  // "No spanning tree instance exists." / spanning tree off: nothing held.
  let instance = null;
  for (const raw of String(stp).replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    const head = INSTANCE.exec(line);
    if (head) {
      instance = head[1];
      continue;
    }
    const m = ROW.exec(line.trim());
    if (!m) continue;
    const reasons = [...m[4].matchAll(/\*([A-Z]+)_Inc\b/gi)].map((r) => reasonFrom(r[1]));
    addStp(ports, m[1], {
      state: m[3], role: ROLES[m[2].toLowerCase()] || m[2], reasons, instance,
    });
  }
  if (!isCliError(stpInconsistent)) {
    for (const line of String(stpInconsistent).replace(/\r/g, '').split('\n')) {
      const m = /^(MST\d+|VLAN\d+)\s+(\S+)\s+(.*Inconsistent)\s*$/i.exec(line.trim());
      if (m) addStp(ports, m[2], { state: 'blocking', reasons: [reasonFrom(m[3])], instance: m[1] });
    }
  }
  if (!isCliError(errDisabled)) {
    for (const line of String(errDisabled).replace(/\r/g, '').split('\n')) {
      // Port, name (may hold spaces), "err-disabled", reason, VLANs.
      const m = /^(\S+)\s.*?\berr-disabled\s+(\S+)/i.exec(line.trim());
      if (m && STP_ERRDISABLE.test(m[2])) addStp(ports, m[1], { state: 'blocking', reasons: [reasonFrom(m[2])] });
    }
  }
  return ports;
}

module.exports = { parseIosStp };
