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

/**
 * How long a remembered answer stands for the switch: two Network Map
 * intervals. Past that the map has stopped reading the switch through the
 * cloud (collection off, the switch offline in the cloud, the read failing),
 * and Port Identity treats its spanning tree as not read rather than
 * re-stamping an old answer as new.
 */
function maxAgeMs() {
  const interval = parseInt(process.env.TOPOLOGY_INTERVAL, 10) || 21600000;
  return 2 * interval;
}

/** Every switch remembered for one integration and still fresh: Map serial -> { ports, readAt }. */
function forIntegration(integrationId, { now = Date.now() } = {}) {
  const prefix = `${integrationId ?? 'env'}|`;
  const oldest = now - maxAgeMs();
  const out = new Map();
  for (const [key, value] of entries) {
    if (!key.startsWith(prefix)) continue;
    if (new Date(value.readAt).getTime() < oldest) entries.delete(key);
    else out.set(key.slice(prefix.length), value);
  }
  return out;
}

function clear() { entries.clear(); }

module.exports = {
  remember, lookup, forIntegration, clear, maxAgeMs,
};
