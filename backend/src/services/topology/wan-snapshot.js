/**
 * What one device says about the way out of the network, read in the same
 * topology pass as its links. Stored whole on DeviceTopologyState.wan:
 *
 *   {
 *     uplinks:  [{ name, kind, up }]                 WAN uplinks its cloud reports
 *     routes:   [{ vrf, nextHop, interface }]  its default routes
 *     publicIp: "203.0.113.1" | null                 the address its cloud sees it from
 *   }
 *
 * `kind` is internet or lte, `up` true, false or null (not said). Nothing here
 * is worked out: what the map concludes from it is in beyond.js.
 */

const { bareIp } = require('./vxlan-membership');

const UPLINK_KINDS = ['internet', 'lte'];

/** Addresses that never appear on the Internet, so they say nothing about reaching it. */
function isPublicIp(value) {
  const ip = bareIp(value);
  if (!ip) return false;
  const [a, b] = ip.split('.').map(Number);
  if (ip.split('.').some((o) => Number(o) > 255)) return false;
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
  );
}

/**
 * Normalize a parser's output into the stored snapshot.
 * @param {{ uplinks?: Object[], routes?: Object[], publicIp?: string }} input
 * @returns {Object|null} null when the device says nothing about a way out
 */
function makeWanSnapshot({ uplinks = [], routes = [], publicIp = null } = {}) {
  const uplinkList = uplinks
    .filter((u) => u?.name)
    .map((u) => ({
      name: String(u.name),
      kind: UPLINK_KINDS.includes(u.kind) ? u.kind : 'internet',
      up: typeof u.up === 'boolean' ? u.up : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const seen = new Set();
  const routeList = [];
  for (const r of routes) {
    const nextHop = bareIp(r?.nextHop);
    const key = `${r?.vrf || ''}|${nextHop}`;
    if (!nextHop || nextHop === '0.0.0.0' || seen.has(key)) continue;
    seen.add(key);
    routeList.push({
      vrf: r.vrf || null, nextHop, interface: r.interface || null,
    });
  }
  routeList.sort((a, b) => a.nextHop.localeCompare(b.nextHop, undefined, { numeric: true }));

  const address = bareIp(publicIp);
  if (!uplinkList.length && !routeList.length && !address) return null;
  return { uplinks: uplinkList, routes: routeList, publicIp: address };
}

module.exports = {
  makeWanSnapshot, isPublicIp,
};
