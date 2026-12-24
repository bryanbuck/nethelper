/**
 * Cisco IOS / IOS-XE: the default route's next hops, read in the same SSH
 * session as the switch's neighbors.
 *
 *   show ip route 0.0.0.0     "  * 192.0.2.1", or "  * 192.0.2.1, from …, via Vlan10"
 *   show ip cef 0.0.0.0/0     "  nexthop 192.0.2.1 Vlan10"
 *   show ip default-gateway   "192.0.2.1", or "0.0.0.0" when none is set
 *
 * Checked on a 3560E (IOS 15.0(1)SE2, 2026-12-23; tests/fixtures/ios-live/):
 * a static default route there names no interface, so the forwarding table
 * supplies it. The dynamic-routing and several-next-hop forms, and a layer-2
 * switch's gateway, are from the command reference. `show ip route` alone would
 * also do, but prints a router's whole table.
 *
 * Only the global table: other VRFs (IOS-XE's Mgmt-vrf) are not read.
 */

const IPV4 = '\\d{1,3}(?:\\.\\d{1,3}){3}';
const DESCRIPTOR = new RegExp(`^\\s+(?:\\*\\s+)?(${IPV4})(?:,.*?\\bvia ([A-Za-z][\\w./-]*))?`);
const NEXTHOP = new RegExp(`^\\s+nexthop (${IPV4}) (\\S+)`, 'gm');
const IOS_ERROR = /^\s*% ?(Invalid|Incomplete|Ambiguous|Unknown)/m;
const refused = (text) => typeof text !== 'string' || !text.trim() || IOS_ERROR.test(text);

/**
 * @param outputs { route, cef, gateway } raw command outputs
 * @returns {{ vrf, nextHop, interface }[]}
 * @throws when neither the route nor the gateway could be read
 */
function parseIosDefaultRoutes({ route, cef, gateway } = {}) {
  if (refused(route) && refused(gateway)) throw new Error('show ip route did not answer');

  const outOf = new Map();
  if (!refused(cef)) for (const [, ip, name] of cef.matchAll(NEXTHOP)) outOf.set(ip, name);

  const routes = [];
  if (!refused(route)) {
    const lines = route.split(/\r?\n/);
    const start = lines.findIndex((l) => /^\s*Routing Descriptor Blocks:/.test(l));
    for (const line of start < 0 ? [] : lines.slice(start + 1)) {
      const m = line.match(DESCRIPTOR);
      if (m) routes.push({ vrf: 'default', nextHop: m[1], interface: m[2] || outOf.get(m[1]) || null });
    }
  }
  if (routes.length || refused(gateway)) return routes;

  // `ip default-gateway` is what a switch that doesn't route uses instead.
  const own = gateway.trim().match(new RegExp(`^${IPV4}$`));
  return own && own[0] !== '0.0.0.0' ? [{ vrf: 'default', nextHop: own[0], interface: null }] : [];
}

module.exports = { parseIosDefaultRoutes };
