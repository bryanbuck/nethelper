/**
 * Discovery: where each scanned host's MAC came from, and why a host has
 * none. Stored on DiscoveredDevice (macSource / macMissing) by
 * services/discovery.service.js. Mirrored by frontend/src/models/discovery-mac.js
 * (labels and explanations live there; parity-tested).
 */

/** The source that gave a host its MAC, in the order the scan tries them. */
const MAC_SOURCES = Object.freeze([
  'nmap', //           the sweep itself (nmap prints MACs on the local segment when run as root)
  'neighbor-table', // the server's own ARP/neighbor table, read after the sweep
  'this-server', //    the scanned host is the NetHelper server: its own network interface
  'port-identity', //  the one MAC a switch sees on the host's IP right now
  'cloud', //          a cloud inventory device matched by the host's IP
]);

/** Why a host came back without a MAC (null when it has one). */
const MAC_MISSING_REASONS = Object.freeze([
  'bridge-network', // the backend runs in Docker's bridge network: the server's ARP table is out of reach
  'routed', //         on a subnet the server has no interface on, and Port Identity has no MAC for its IP
  'collection-off', // routed, and Port Identity collection is turned off
  'several-macs', //   Port Identity sees more than one MAC on its IP right now
  'no-arp-entry', //   on one of the server's own segments, yet missing from its ARP table
]);

module.exports = { MAC_SOURCES, MAC_MISSING_REASONS };
