/**
 * AOS-CX spanning tree, per port: what blocks a port that is up.
 *
 * The interface's own `forwarding_state` stays `forwarding: true` while STP
 * blocks it (seen on a 6300F, FL.10.16, 2026-11-30, with Root Guard holding
 * a port), so the state comes from each STP instance's port table:
 *
 *   GET /system/stp_instances?depth=1                   { "mstp,0": uri, ... }
 *   GET /system/stp_instances/mstp,0/stp_instance_ports?depth=2&attributes=…
 *       { "1/1/25": { port_state: "Blocking", port_role: "Alternate",
 *                     boundary_port: true,
 *                     port_inconsistent: { root_guard: true, loop_guard: false,
 *                       bpdu_guard: false, pvid_mismatch: false, rpvst_guard: false } } }
 *
 * The instance key is used as listed (`mstp,0`): an encoded comma is refused.
 * Live capture: tests/fixtures/aos-cx-live/stp-instance-ports.json.
 */

const { INCONSISTENT_LABELS, reasonLabel, addStp } = require('../ports/stp');

const STP_PORT_ATTRIBUTES = 'port_state,port_role,port_inconsistent,boundary_port';
// RPVST has one instance per VLAN; read at most this many.
const STP_INSTANCE_LIMIT = 64;

/**
 * Instance port tables -> Map port key -> { state, role, inconsistent, instances }
 * (the shared shape and inclusion rule in ports/stp.js).
 * @param {Object} byInstance { "mstp,0": { "1/1/25": {...} }, ... }
 */
function parseCxStp(byInstance) {
  const ports = new Map();
  for (const [instance, table] of Object.entries(byInstance || {})) {
    for (const [port, entry] of Object.entries(table || {})) {
      if (!entry || typeof entry !== 'object') continue;
      addStp(ports, port, {
        state: entry.port_state,
        role: entry.port_role ? String(entry.port_role) : null,
        reasons: Object.entries(entry.port_inconsistent || {}).filter(([, on]) => on === true).map(([k]) => reasonLabel(k)),
        instance,
      });
    }
  }
  return ports;
}

/** Plain object form of parseCxStp, for JSON (the Live tab rows, stored summaries). */
function stpByPort(byInstance) {
  return Object.fromEntries(parseCxStp(byInstance));
}

module.exports = {
  parseCxStp, stpByPort, STP_PORT_ATTRIBUTES, STP_INSTANCE_LIMIT, INCONSISTENT_LABELS,
};
