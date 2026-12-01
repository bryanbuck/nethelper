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

const { normalizePortName } = require('../topology/neighbor');

const STP_PORT_ATTRIBUTES = 'port_state,port_role,port_inconsistent,boundary_port';
// RPVST has one instance per VLAN; read at most this many.
const STP_INSTANCE_LIMIT = 64;

const INCONSISTENT_LABELS = {
  root_guard: 'Root Guard',
  loop_guard: 'Loop Guard',
  bpdu_guard: 'BPDU Guard',
  pvid_mismatch: 'PVID mismatch',
  rpvst_guard: 'RPVST Guard',
};

const reasonLabel = (key) => INCONSISTENT_LABELS[key] || key.replace(/_/g, ' ');

/**
 * Instance port tables -> Map port key -> { state, role, inconsistent, instances }
 * for the ports worth showing: blocked or discarding in some instance with a
 * role other than Disabled (a down port is Disabled and blocking, which says
 * nothing), or held inconsistent. `inconsistent` lists the reasons by label;
 * `instances` names the instances that block the port.
 * @param {Object} byInstance { "mstp,0": { "1/1/25": {...} }, ... }
 */
function parseCxStp(byInstance) {
  const ports = new Map();
  for (const [instance, table] of Object.entries(byInstance || {})) {
    for (const [port, entry] of Object.entries(table || {})) {
      if (!entry || typeof entry !== 'object') continue;
      const state = String(entry.port_state || '').toLowerCase();
      const role = entry.port_role ? String(entry.port_role) : null;
      const reasons = Object.entries(entry.port_inconsistent || {}).filter(([, on]) => on === true).map(([k]) => reasonLabel(k));
      const blocking = (state === 'blocking' || state === 'discarding') && role !== 'Disabled';
      if (!blocking && !reasons.length) continue;
      const key = normalizePortName(port);
      const p = ports.get(key) || {
        state: 'forwarding', role: null, inconsistent: [], instances: [],
      };
      if (blocking) {
        p.state = 'blocking';
        p.role = p.role || role;
        p.instances.push(instance);
      }
      for (const r of reasons) if (!p.inconsistent.includes(r)) p.inconsistent.push(r);
      ports.set(key, p);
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
