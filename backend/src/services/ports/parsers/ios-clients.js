/**
 * Port Identity: Cisco IOS / IOS-XE client tables over the CLI.
 *
 * Built from Cisco's documented output and run against a 3560E (IOS
 * 15.0(1)SE2, 2026-11-30; every table captured in tests/fixtures/ios-live/,
 * except a powered PoE port and DHCP snooping bindings).
 *
 *   show mac address-table         "   1    0011.2233.4455    DYNAMIC     Gi0/1"
 *                                  (4500/6500: "*  100  0011.2233.4455  dynamic  Yes  5  Gi1/1")
 *   show ip arp                    "Internet  10.0.0.5   5   0011.2233.4455  ARPA   Vlan10"
 *   show interfaces status         Port, Name (cut at 18), Status, Vlan (number|trunk|routed), …
 *   show interfaces description    Interface, Status, Protocol, Description (whole)
 *   show etherchannel summary      "1      Po1(SU)      LACP      Gi0/1(P)    Gi0/2(P)"
 *   show power inline              Interface, Admin, Oper, Power, Device, Class, Max
 *   show ip dhcp snooping binding  "00:11:22:33:44:55  10.1.1.5  86300  dhcp-snooping  10  GigabitEthernet0/1"
 *
 * CPU/system entries are dropped; a static entry on a physical port (port
 * security) is a client and is kept.
 */

const { normalizeMac } = require('../../../utils/device-key');
const { normalizePortName } = require('../../topology/neighbor');
const { parseIosStp } = require('./ios-stp');
const {
  isCliError, toObservations, poeStatus, watts, IPV4,
} = require('./client-common');

const DOTTED_MAC = /^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/i;
// A switch port or port-channel, in either spelling (Gi0/1, GigabitEthernet1/0/1, Po1).
const PHYSICAL = /^(?:gi|fa|te|tw|fi|twe|fo|hu|eth|po)\d+(?:\/\d+)*$/;
const isPort = (name) => PHYSICAL.test(normalizePortName(name));
const isLag = (name) => /^po\d+$/.test(normalizePortName(name));

function parseInterfaces({ status, descriptions, etherchannel }) {
  if (isCliError(status)) return null;
  const ports = new Map();
  const lagOf = new Map();
  const lines = status.replace(/\r/g, '').split('\n');
  const header = lines.find((l) => /^Port\s+Name\s+Status\s+Vlan/.test(l));
  if (!header) return null;
  const nameAt = header.indexOf('Name');
  const statusAt = header.indexOf('Status');
  for (const line of lines) {
    const port = line.split(/\s+/)[0];
    if (line === header || !isPort(port)) continue;
    const [state, vlan] = line.slice(statusAt).trim().split(/\s+/);
    ports.set(normalizePortName(port), {
      port,
      type: isLag(port) ? 'lag' : 'system',
      linkUp: state ? state === 'connected' : null,
      adminUp: state ? state !== 'disabled' : null,
      description: line.slice(nameAt, statusAt).trim() || null,
      native: /^\d+$/.test(vlan || '') ? Number(vlan) : null,
    });
  }
  if (!isCliError(descriptions)) {
    const dLines = descriptions.replace(/\r/g, '').split('\n');
    const dHeader = dLines.find((l) => /^Interface\s+Status\s+Protocol/.test(l));
    const at = dHeader ? dHeader.indexOf('Description') : -1;
    for (const line of at < 0 ? [] : dLines) {
      const p = ports.get(normalizePortName(line.split(/\s+/)[0]));
      const text = line.slice(at).trim();
      if (p && line !== dHeader && text) p.description = text;
    }
  }
  if (!isCliError(etherchannel)) {
    let group = null;
    for (const line of etherchannel.replace(/\r/g, '').split('\n')) {
      const head = /^\d+\s+(Po\d+)\(\w+\)/.exec(line.trim());
      if (head) [, group] = head;
      else if (!/^\s+\S+\(\w+\)/.test(line)) group = null; // not a continuation line
      if (!group) continue;
      for (const m of line.matchAll(/([A-Za-z]+\d+(?:\/\d+)*)\(\w+\)/g)) {
        if (!isLag(m[1]) && isPort(m[1])) lagOf.set(normalizePortName(m[1]), group);
      }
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
 * @param outputs  { macs, arp, status, descriptions, etherchannel, poe, dhcp } raw command outputs
 * @throws when the MAC table itself could not be read
 */
function parseIosClientTables(outputs = {}) {
  if (isCliError(outputs.macs)) {
    throw new Error(`The switch did not return its MAC address table${outputs.macs ? ` ("${String(outputs.macs).trim().split('\n')[0]}")` : ''}`);
  }
  const ifaces = parseInterfaces(outputs);

  const entries = [];
  for (const line of outputs.macs.split('\n')) {
    const tokens = line.trim().replace(/^\*\s*/, '').split(/\s+/);
    const at = tokens.findIndex((t) => DOTTED_MAC.test(t));
    const port = tokens[tokens.length - 1];
    if (at < 1 || at === tokens.length - 1 || !/^\d+$/.test(tokens[at - 1]) || !isPort(port)) continue;
    entries.push({ port, mac: normalizeMac(tokens[at]), vlan: Number(tokens[at - 1]) });
  }

  const arp = [];
  if (!isCliError(outputs.arp)) {
    for (const line of outputs.arp.split('\n')) {
      const t = line.trim().split(/\s+/);
      if (t[0] !== 'Internet' || !IPV4.test(t[1] || '') || !DOTTED_MAC.test(t[3] || '')) continue;
      arp.push({ ip: t[1], mac: normalizeMac(t[3]), port: isPort(t[5] || '') ? t[5] : null });
    }
  }

  const poe = new Map();
  if (!isCliError(outputs.poe)) {
    for (const line of outputs.poe.split('\n')) {
      // Interface Admin Oper Power Device(may hold spaces) Class Max
      const m = /^(\S+)\s+(auto|static|off|never)\s+(\S+)\s+(\d+(?:\.\d+)?)\s+(.*?)\s+(\S+)\s+\d+(?:\.\d+)?\s*$/.exec(line);
      if (!m || !isPort(m[1])) continue;
      const status = /^(off|never)$/.test(m[2]) ? 'disabled' : poeStatus(m[3]);
      poe.set(normalizePortName(m[1]), {
        status, pdClass: /^\d$/.test(m[6]) && status === 'delivering' ? m[6] : null, powerW: watts(m[4]),
      });
    }
  }

  const bindings = [];
  if (!isCliError(outputs.dhcp)) {
    for (const line of outputs.dhcp.split('\n')) {
      const t = line.trim().split(/\s+/);
      const mac = normalizeMac(t[0]);
      if (t.length < 6 || !/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(t[0]) || !mac || !IPV4.test(t[1])) continue;
      bindings.push({
        mac, ip: t[1], vlan: /^\d+$/.test(t[4]) ? Number(t[4]) : null, port: t[5] || null,
      });
    }
  }

  return {
    observations: toObservations(entries, ifaces), infraPorts: new Set(), arp, ifaces, poe, bindings,
    // null when spanning tree wasn't read: the stored state is kept.
    stp: parseIosStp(outputs),
  };
}

module.exports = { parseIosClientTables };
