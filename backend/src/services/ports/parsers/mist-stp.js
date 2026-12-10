/**
 * Juniper Mist spanning tree per switch port (ports/stp.js shape), from the
 * org port stats search (/api/v1/orgs/:org/stats/ports/search, unfiltered).
 * Checked against a Mist-managed EX4000-12MP on 2026-12-10 with a loop cable
 * between two ports (fixtures in tests/fixtures/mist-live/stp-*.json):
 *
 *   { mac: <switch>, port_id: "ge-0/0/7", up: true,  stp_state: "blocking", stp_role: "backup" }
 *   { mac: <switch>, port_id: "ge-0/0/6", up: false, stp_state: "blocking",
 *     stp_role: "disabled-bpdu-inconsistent" }                     (BPDU protection)
 *   stp_state/stp_role "" on a down port or one STP doesn't run on.
 *
 * Mist reports a port's stats about a minute after a change.
 */

const { normalizeMac } = require('../../../utils/device-key');
const { addStp, reasonFrom } = require('../stp');

/**
 * @param {Object[]} ports  the search's results
 * @returns {Map<string, Map>} normalized switch MAC -> port key -> stp, for
 *   every switch the search listed (a switch with nothing held has an empty Map)
 */
function parseMistStp(ports) {
  const bySwitch = new Map();
  for (const p of ports || []) {
    const mac = normalizeMac(p?.mac);
    if (!mac || !p.port_id) continue;
    if (!bySwitch.has(mac)) bySwitch.set(mac, new Map());
    const role = String(p.stp_role || '');
    const held = /^([a-z]+)-(.+)-inconsistent$/i.exec(role);
    const word = held ? held[1] : role;
    addStp(bySwitch.get(mac), p.port_id, {
      state: p.stp_state,
      // "backup" -> "Backup", the other platforms' wording.
      role: word ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : null,
      reasons: held ? [reasonFrom(held[2])] : [],
    });
  }
  return bySwitch;
}

module.exports = { parseMistStp };
