/**
 * Port Identity: AOS-S (ArubaOS-Switch / ProVision) client tables over the
 * CLI. Checked against a live 2930F (WC.16.11; fixtures in
 * tests/fixtures/aos-s-live/port-clients/):
 *
 *   show mac-address                  "  005056-8015f9     7        101"
 *   show arp                          "  172.16.1.20   005056-8070d0  dynamic 7"
 *   show interfaces status            Port, Name (cut at 10), Status Up|Down, …, Tagged, Untagged
 *   show name                         Port, Type, Name (the whole name)
 *   show trunks                       "  1  | name  100/1000T | Trk1  LACP"
 *   show power-over-ethernet brief    per port: PD Pwr Draw, PoE Port Status, PLC Cls
 *   show dhcp-snooping binding        MacAddress, IP, VLAN, Interface, Time Left
 *
 * A MAC behind a trunk group is listed on TrkN. Tables are read by their
 * dashed ruler, because the shell trims the first header line.
 */

const { normalizeMac } = require('../../../utils/device-key');
const { normalizePortName } = require('../../topology/neighbor');
const { parseAosSStp } = require('./aos-s-stp');
const {
  isCliError, rulerRows, toObservations, poeStatus, watts, IPV4,
} = require('./client-common');

const MAC = /^[0-9a-f]{6}-[0-9a-f]{6}$/i;
const vlanOf = (v) => (/^\d+$/.test(v || '') ? Number(v) : null);

function parseInterfaces({ status, names, trunks }) {
  if (isCliError(status) && isCliError(names)) return null;
  const ports = new Map();
  const lagOf = new Map();
  const entry = (port) => {
    const key = normalizePortName(port);
    if (!ports.has(key)) {
      ports.set(key, {
        port, type: 'system', linkUp: null, adminUp: null, description: null, native: null,
      });
    }
    return ports.get(key);
  };
  if (!isCliError(status)) {
    // Port, Name, Status, Config-mode, Speed, Type, Tagged, Untagged
    for (const c of rulerRows(status, { minColumns: 6 })) {
      if (!c[0] || c.length < 8) continue;
      const p = entry(c[0]);
      if (/^(up|down)$/i.test(c[2])) p.linkUp = /^up$/i.test(c[2]);
      p.description = c[1] || null;
      p.native = vlanOf(c[7]);
    }
  }
  if (!isCliError(names)) {
    // Port, Type, Name: the whole name (status cuts it at 10 characters).
    for (const c of rulerRows(names, { minColumns: 3 })) {
      if (!c[0]) continue;
      const p = entry(c[0]);
      if (c[2]) p.description = c[2];
    }
  }
  if (!isCliError(trunks)) {
    // Port | Name Type | Group Type
    for (const c of rulerRows(trunks, { minColumns: 4 })) {
      const group = c[3];
      if (!c[0] || !/^trk\d+$/i.test(group || '')) continue;
      lagOf.set(normalizePortName(c[0]), group);
      const key = normalizePortName(group);
      if (!ports.has(key)) {
        ports.set(key, {
          port: group, type: 'lag', linkUp: null, adminUp: null, description: null, native: null,
        });
      }
    }
  }
  return { ports, lagOf };
}

/**
 * @param outputs  { macs, arp, status, names, trunks, poe, dhcp } raw command outputs
 * @throws when the MAC table itself could not be read
 */
function parseAosSClientTables(outputs = {}) {
  if (isCliError(outputs.macs)) {
    throw new Error(`The switch did not return its MAC address table${outputs.macs ? ` ("${String(outputs.macs).trim().split('\n')[0]}")` : ''}`);
  }
  const ifaces = parseInterfaces(outputs);

  const entries = [];
  for (const line of outputs.macs.split('\n')) {
    const [mac, port, vlan] = line.trim().split(/\s+/);
    if (!MAC.test(mac || '') || !port) continue;
    entries.push({ port, mac: normalizeMac(mac), vlan: vlanOf(vlan) });
  }

  const arp = [];
  if (!isCliError(outputs.arp)) {
    for (const line of outputs.arp.split('\n')) {
      const [ip, mac, , port] = line.trim().split(/\s+/);
      if (!IPV4.test(ip || '') || !MAC.test(mac || '')) continue;
      arp.push({ ip, mac: normalizeMac(mac), port: port || null });
    }
  }

  const poe = new Map();
  if (!isCliError(outputs.poe)) {
    // PoE Port, Pwr Enab, Priority, Pre-std, Alloc Cfg, Alloc Actual, PSE Rsrvd, PD Draw, Status, Cls, Type
    for (const c of rulerRows(outputs.poe, { minColumns: 9 })) {
      const status = poeStatus(c[8]);
      if (!c[0] || !status) continue;
      poe.set(normalizePortName(c[0]), {
        status: /^no$/i.test(c[1]) ? 'disabled' : status,
        pdClass: /^\d$/.test(c[9] || '') && status === 'delivering' ? c[9] : null,
        powerW: watts(c[7]),
      });
    }
  }

  const bindings = [];
  if (!isCliError(outputs.dhcp)) {
    for (const line of outputs.dhcp.split('\n')) {
      const [mac, ip, vlan, port] = line.trim().split(/\s+/);
      if (!MAC.test(mac || '') || !IPV4.test(ip || '')) continue;
      bindings.push({ mac: normalizeMac(mac), ip, vlan: vlanOf(vlan), port: port || null });
    }
  }

  return {
    observations: toObservations(entries, ifaces), infraPorts: new Set(), arp, ifaces, poe, bindings,
    // null when spanning tree wasn't read: the stored state is kept.
    stp: parseAosSStp(outputs),
  };
}

module.exports = { parseAosSClientTables };
