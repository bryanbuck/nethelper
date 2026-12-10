/**
 * Aruba Central (New Central) spanning tree per port, from the per-switch
 * interfaces list the Network Map's VLAN read already fetches
 * (/network-monitoring/v1/switches/{serial}/interfaces;
 * aruba-central.provider.js getSwitchVlans()):
 *
 *   stpPortState        "Forwarding" | "Blocking" | ... | null
 *   stpPortRole         "Designated" | "Root" | "Alternate" | ... | null
 *   stpPortInconsistent null when nothing holds the port (form when set: not yet seen)
 *   stpInstanceType/Id  "mstp" / 0
 *
 * Live capture (6300F, forwarding ports only): tests/fixtures/central-live/
 * switch-6300f.json. Central leaves every STP field null for an AOS-S
 * (switch-2930f.json), which is "not read", not "nothing blocked".
 */

const { addStp, reasonsFrom } = require('../stp');

/**
 * @param {Object[]} interfaces  the list's items
 * @returns {Map|null} port key -> stp (ports/stp.js), or null when the list
 *   carries no spanning-tree state at all
 */
function parseCentralStp(interfaces) {
  const items = (interfaces || []).filter((i) => i && typeof i === 'object');
  if (!items.some((i) => i.stpPortState != null || i.stpPortRole != null)) return null;
  const ports = new Map();
  for (const item of items) {
    const port = item.name ?? item.id;
    if (!port || String(item.type || '').toLowerCase() === 'vlan') continue;
    const instance = item.stpInstanceType != null
      ? `${String(item.stpInstanceType).toLowerCase()},${item.stpInstanceId ?? 0}`
      : null;
    addStp(ports, port, {
      state: item.stpPortState,
      role: item.stpPortRole || null,
      reasons: reasonsFrom(item.stpPortInconsistent),
      instance,
    });
  }
  return ports;
}

module.exports = { parseCentralStp };
