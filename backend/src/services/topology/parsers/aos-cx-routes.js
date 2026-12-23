/**
 * AOS-CX REST: the default route's next hops, in every VRF, from one GET:
 * `system/vrfs/*\/routes/0.0.0.0%2F0/nexthops?depth=1&attributes=ip_address,port`.
 *
 * Shape (two switches, 2026-12-23; tests/fixtures/aos-cx-live/default-route.json):
 *
 *   { "<vrf>": { "0.0.0.0/0": { "<key>": { ip_address, port: { "<interface>": "<uri>" } } } } }
 *
 * The key was "" on both. depth=2 expands the whole interface (19 KB for one route).
 */

const DEFAULT_ROUTE = '0.0.0.0/0';

/** @returns {{ vrf, nextHop, interface }[]} */
function parseCxDefaultRoutes(response) {
  const routes = [];
  for (const [vrf, prefixes] of Object.entries(response || {})) {
    for (const hop of Object.values(prefixes?.[DEFAULT_ROUTE] || {})) {
      if (!hop || typeof hop !== 'object' || !hop.ip_address) continue;
      routes.push({ vrf, nextHop: hop.ip_address, interface: Object.keys(hop.port || {})[0] || null });
    }
  }
  return routes;
}

module.exports = { parseCxDefaultRoutes };
