/**
 * Spanning tree per port, the one shape every platform's reader produces
 * (AOS-CX REST today; IOS, AOS-S, Junos and the clouds plug into the same
 * helpers). Pure.
 *
 *   Map port key -> { state: 'blocking'|'forwarding', role, inconsistent: [label], instances: [name] }
 *
 * Only ports worth showing are kept: blocked or discarding in some instance
 * with a role other than Disabled (a down port is Disabled and blocking, which
 * says nothing), or held inconsistent by a guard. `role` is the platform's own
 * word, or null where the platform doesn't report one; `inconsistent` lists
 * the reasons by label; `instances` names the instances that block the port.
 *
 * A reader returns `stp` as a Map when it read spanning tree (an empty Map:
 * nothing is held) and null when it didn't or the read failed, so the stored
 * state is kept rather than cleared (port-client.service.js applyDevice()).
 */

const { normalizePortName } = require('../topology/neighbor');

// Reason keys as the platforms name them -> the label shown and alerted on.
// The frontend explains each label (models/port-clients.js STP_REASONS;
// parity-tested).
const INCONSISTENT_LABELS = {
  root_guard: 'Root Guard',
  loop_guard: 'Loop Guard',
  bpdu_guard: 'BPDU Guard',
  pvid_mismatch: 'PVID mismatch',
  rpvst_guard: 'RPVST Guard',
};

const reasonLabel = (key) => INCONSISTENT_LABELS[key] || String(key).replace(/_/g, ' ');

const LABEL_BY_NAME = new Map(Object.entries(INCONSISTENT_LABELS).map(([k, label]) => [k.replace(/_/g, ''), label]));
for (const label of Object.values(INCONSISTENT_LABELS)) LABEL_BY_NAME.set(label.toLowerCase().replace(/[^a-z]/g, ''), label);
// Short forms the platforms print once "inconsistent" is cut off: IOS
// "*LOOP_Inc" / "Loop Inconsistent", Junos "(Bpdu-Incon)", the IOS
// err-disable reason "bpduguard", Mist "disabled-bpdu-inconsistent".
for (const [word, label] of [['root', 'Root Guard'], ['loop', 'Loop Guard'], ['bpdu', 'BPDU Guard'], ['bpduerror', 'BPDU Guard'], ['pvid', 'PVID mismatch'], ['rpvst', 'RPVST Guard']]) {
  LABEL_BY_NAME.set(word, label);
}

/**
 * A reason as a platform words it ("root_guard", "Root Guard", "ROOT-GUARD",
 * "root guard inconsistent") -> its label; an unknown one is kept readable.
 */
function reasonFrom(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const squashed = text.toLowerCase().replace(/[^a-z]/g, '').replace(/(?:inconsistent|incon|inc)$/, '');
  return LABEL_BY_NAME.get(squashed) || reasonLabel(text);
}

/**
 * Reasons from a field whose form isn't settled: an object of flags
 * ({ root_guard: true }), a list of names, or one name. Empty for none.
 */
function reasonsFrom(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(reasonFrom).filter(Boolean);
  if (typeof value === 'object') return Object.entries(value).filter(([, on]) => on === true).map(([k]) => reasonFrom(k)).filter(Boolean);
  if (typeof value === 'string' && !/^(none|false|no|n\/a)$/i.test(value.trim())) return [reasonFrom(value)].filter(Boolean);
  return [];
}

// Words for "not forwarding" across platforms: AOS-CX/Mist/Central "Blocking",
// Junos "BLK", IOS "BLK"/"BKN" (broken: held by a guard), AOS-S
// "Inconsistent"/"BpduError".
const BLOCKING_STATES = new Set(['blocking', 'discarding', 'blocked', 'blk', 'dsc', 'bkn', 'broken', 'inconsistent', 'bpduerror']);
const DISABLED_ROLES = new Set(['disabled', 'dis']);

const isBlockingState = (state) => BLOCKING_STATES.has(String(state || '').trim().toLowerCase());
const isDisabledRole = (role) => DISABLED_ROLES.has(String(role || '').trim().toLowerCase());

/**
 * Add one port's state in one instance to `ports`, applying the inclusion
 * rule; repeated calls for the same port (other instances) merge.
 * @param {Map} ports
 * @param {string} port      the platform's port name (normalized here)
 * @param {{ state?, role?, reasons?: string[], instance?: string }} entry
 *        reasons are labels (see reasonLabel for platform keys)
 * @returns {Map} ports
 */
function addStp(ports, port, { state, role = null, reasons = [], instance = null } = {}) {
  if (!port) return ports;
  const held = (reasons || []).filter(Boolean);
  // A Disabled role says nothing on its own (a down port), but a guard can
  // hold a port with that role (Junos "DIS (Bpdu-Incon)", AOS-CX BPDU Guard).
  const blocking = isBlockingState(state) && (!isDisabledRole(role) || held.length > 0);
  if (!blocking && !held.length) return ports;
  const key = normalizePortName(port);
  const p = ports.get(key) || {
    state: 'forwarding', role: null, inconsistent: [], instances: [],
  };
  if (blocking) {
    p.state = 'blocking';
    p.role = p.role || (role ? String(role) : null);
    if (instance && !p.instances.includes(instance)) p.instances.push(instance);
  }
  for (const r of held) if (!p.inconsistent.includes(r)) p.inconsistent.push(r);
  ports.set(key, p);
  return ports;
}

/** A port spanning tree holds inconsistent (a guard): the alert's condition. */
const guardHeld = (stp) => Array.isArray(stp?.inconsistent) && stp.inconsistent.length > 0;

/** Plain object form, for JSON (Live tab rows, stored summaries). */
const toPlain = (ports) => (ports ? Object.fromEntries(ports) : null);

/**
 * One switch's per-port summaries from its PortReadState rows (one per
 * source), newest read winning per port. Spanning tree is the exception: a
 * summary carries `stp` only for a port STP holds, so a newer read that finds
 * the port free has no `stp` key to overwrite an older source's with. A
 * port's `stp` therefore comes only from the row that read spanning tree
 * last (the newest `stpReadAt`); rows that never read it contribute none.
 * @param {Array<{ readAt, stpReadAt?, portSummary }>} rows
 * @returns {Object} port key -> merged summary
 */
function mergePortSummaries(rows = []) {
  const merged = {};
  const time = (t) => (t ? new Date(t).getTime() : 0);
  const stpRow = rows.filter((r) => r.stpReadAt).sort((a, b) => time(b.stpReadAt) - time(a.stpReadAt))[0];
  for (const row of [...rows].sort((a, b) => time(a.readAt) - time(b.readAt))) {
    for (const [key, value] of Object.entries(row.portSummary || {})) {
      // No row stamped yet (rows written before stpReadAt existed): newest read wins, stp included.
      const { stp: _stp, ...rest } = value || {};
      merged[key] = { ...merged[key], ...(stpRow ? rest : value) };
    }
  }
  for (const [key, value] of Object.entries(stpRow?.portSummary || {})) {
    if (value?.stp) merged[key] = { ...merged[key], stp: value.stp };
  }
  return merged;
}

module.exports = {
  mergePortSummaries,
  INCONSISTENT_LABELS,
  reasonLabel,
  reasonFrom,
  reasonsFrom,
  isBlockingState,
  isDisabledRole,
  addStp,
  guardHeld,
  toPlain,
};
