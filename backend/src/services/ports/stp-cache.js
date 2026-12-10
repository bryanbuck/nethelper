/**
 * Spanning-tree state a cloud read as a side effect of another read, kept
 * until Port Identity asks for it: Aruba Central's per-switch interfaces list
 * is fetched by the Network Map's VLAN read (topology pass), and Port
 * Identity takes the STP fields from here instead of calling Central again
 * (decided 2026-12-10: no extra Central calls).
 *
 * In memory, single instance. Empty after a restart until the next topology
 * pass; Port Identity keeps the stored state meanwhile (a switch missing here
 * is "not read").
 */

const entries = new Map(); // `${integrationId}|${serial}` -> { ports: Map, readAt: Date }

const keyOf = (integrationId, serial) => `${integrationId ?? 'env'}|${serial}`;

function remember(integrationId, serial, ports, readAt = new Date()) {
  if (!serial || !(ports instanceof Map)) return;
  entries.set(keyOf(integrationId, serial), { ports, readAt });
}

/** @returns {{ ports: Map, readAt: Date }|null} */
function lookup(integrationId, serial) {
  return entries.get(keyOf(integrationId, serial)) || null;
}

/** Every switch remembered for one integration: Map serial -> { ports, readAt }. */
function forIntegration(integrationId) {
  const prefix = `${integrationId ?? 'env'}|`;
  const out = new Map();
  for (const [key, value] of entries) if (key.startsWith(prefix)) out.set(key.slice(prefix.length), value);
  return out;
}

function clear() { entries.clear(); }

module.exports = {
  remember, lookup, forIntegration, clear,
};
