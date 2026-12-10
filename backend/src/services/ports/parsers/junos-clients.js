/**
 * Port Identity: Junos (EX/QFX) client tables as XML: the NETCONF replies,
 * or the same tables from the CLI with `| display xml` (the SSH fallback), so
 * one parser serves both transports.
 *
 * Checked against a live EX4000-12MP (Junos 24.4R2, ELS; fixtures in
 * tests/fixtures/junos-live/port-clients/, both the NETCONF replies and the
 * CLI's `| display xml`). Still spec-derived, from Juniper's documented XML:
 * the older non-ELS element names, LAG members (ae-bundle-name), a port that
 * is delivering PoE, and the rows of a DHCP-security binding table (the lab
 * switch had none; its empty reply confirmed the RPC and the wrapper).
 *
 *   <get-ethernet-switching-table-information/>     show ethernet-switching table
 *     ELS:     l2ng-l2ald-mac-entry-vlan { l2ng-l2-vlan-id, l2ng-mac-entry { l2ng-l2-mac-address,
 *              l2ng-l2-mac-flags (D = dynamic), l2ng-l2-mac-logical-interface "ge-0/0/1.0" } }
 *     non-ELS: mac-table-entry { mac-vlan, mac-vlan-tag?, mac-address, mac-type Learn, mac-interfaces }
 *   <get-arp-table-information><no-resolve/>…       show arp no-resolve
 *     arp-table-entry { mac-address, ip-address, interface-name "irb.10 [ge-0/0/1.0]" }
 *   <get-interface-information><terse/>…            show interfaces terse
 *     physical-interface { name, admin-status, oper-status, description?, …ae-bundle-name "ae0.0" }
 *   <get-interface-information><descriptions/>…     show interfaces descriptions
 *   <get-poe-interface-information/>                show poe interface
 *     interface-information-detail|interface-information { interface-name, interface-status ON|OFF|…,
 *     interface-power "4.9W", interface-class }
 *   <get-dhcp-security-binding/>                    show dhcp-security binding
 *     dhcp-security-entries { dhcp-security-binding { ip-address, mac-address, vlan-id (a name), interface-name } }
 */

const { normalizeMac } = require('../../../utils/device-key');
const { normalizePortName } = require('../../topology/neighbor');
const { parseJunosStp } = require('./junos-stp');
const { toObservations, poeStatus, watts, IPV4 } = require('./client-common');

function decode(text) {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}
const pattern = (name, flags) => new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}>`, flags);
function tag(xml, name) {
  const m = pattern(name).exec(xml);
  return m ? decode(m[1]) : null;
}
function blocks(xml, name) {
  return [...String(xml || '').matchAll(pattern(name, 'g'))].map((m) => m[1]);
}

// Revenue ports and aggregated Ethernet; not irb/vtep/vme/me/lo/esi.
const PHYSICAL = /^(?:ge|xe|et|mge|fe)-\d+\/\d+\/\d+(?::\d+)?$/;
const LAG = /^ae\d+$/;
const unit = (name) => String(name || '').trim().replace(/\.\d+$/, '');
const isPort = (name) => PHYSICAL.test(name) || LAG.test(name);
const hasXml = (text) => /<[\w.:-]+[\s>]/.test(String(text || ''));

function parseInterfaces({ interfaces, descriptions }) {
  if (!hasXml(interfaces)) return null;
  const ports = new Map();
  const lagOf = new Map();
  for (const block of blocks(interfaces, 'physical-interface')) {
    const name = tag(block, 'name');
    if (!name || !isPort(name)) continue;
    const admin = tag(block, 'admin-status');
    const oper = tag(block, 'oper-status');
    // The description sits before the logical interfaces; a unit's own is not the port's.
    const own = block.split(/<(?:[\w.-]+:)?logical-interface[\s>]/)[0];
    ports.set(normalizePortName(name), {
      port: name,
      type: LAG.test(name) ? 'lag' : 'system',
      linkUp: oper ? oper === 'up' : null,
      adminUp: admin ? admin === 'up' : null,
      description: tag(own, 'description') || null,
      native: null,
    });
    const bundle = unit(tag(block, 'ae-bundle-name'));
    if (LAG.test(bundle)) lagOf.set(normalizePortName(name), bundle);
  }
  if (hasXml(descriptions)) {
    for (const block of blocks(descriptions, 'physical-interface')) {
      const p = ports.get(normalizePortName(tag(block, 'name')));
      const text = tag(block, 'description');
      if (p && text) p.description = text;
    }
  }
  return { ports, lagOf };
}

function parseMacTable(xml) {
  const entries = [];
  // ELS: one block per VLAN, carrying the VLAN id.
  for (const vlanBlock of blocks(xml, 'l2ng-l2ald-mac-entry-vlan')) {
    const outer = vlanBlock.split(/<(?:[\w.-]+:)?l2ng-mac-entry[\s>]/)[0];
    const blockVlan = Number(tag(outer, 'l2ng-l2-vlan-id'));
    for (const e of blocks(vlanBlock, 'l2ng-mac-entry')) {
      const mac = normalizeMac(tag(e, 'l2ng-l2-mac-address'));
      const port = unit(tag(e, 'l2ng-l2-mac-logical-interface'));
      const flags = tag(e, 'l2ng-l2-mac-flags') || '';
      const vlan = Number(tag(e, 'l2ng-l2-vlan-id')) || blockVlan;
      // D dynamic, S static (configured), P persistent/sticky: clients. Not C (control) or R (remote, VXLAN).
      if (!mac || !isPort(port) || /[CR]/.test(flags)) continue;
      entries.push({ port, mac, vlan: Number.isInteger(vlan) && vlan > 0 ? vlan : null });
    }
  }
  // Non-ELS.
  for (const e of blocks(xml, 'mac-table-entry')) {
    const mac = normalizeMac(tag(e, 'mac-address'));
    const port = unit(tag(e, 'mac-interfaces') || tag(e, 'mac-interface'));
    const type = tag(e, 'mac-type') || '';
    const vlan = Number(tag(e, 'mac-vlan-tag'));
    if (!mac || !isPort(port) || /flood|router/i.test(type)) continue;
    entries.push({ port, mac, vlan: Number.isInteger(vlan) && vlan > 0 ? vlan : null });
  }
  return entries;
}

/**
 * @param replies  { macs, arp, interfaces, descriptions, poe, dhcp } XML text
 *                 (rpc-reply bodies, or `| display xml` output)
 * @throws when the switching table itself could not be read
 */
function parseJunosClientTables(replies = {}) {
  if (!hasXml(replies.macs)) {
    const first = String(replies.macs || '').trim().split('\n')[0];
    throw new Error(`The switch did not return its Ethernet switching table${first ? ` ("${first}")` : ''}`);
  }
  const ifaces = parseInterfaces(replies);

  const arp = [];
  for (const e of blocks(replies.arp, 'arp-table-entry')) {
    const mac = normalizeMac(tag(e, 'mac-address'));
    const ip = tag(e, 'ip-address');
    if (!mac || !IPV4.test(ip || '')) continue;
    // "irb.10 [ge-0/0/1.0]": the physical port is in the brackets.
    const inside = /\[([^\]]+)\]/.exec(tag(e, 'interface-name') || '');
    const port = unit(inside ? inside[1] : '');
    arp.push({ ip, mac, port: isPort(port) ? port : null });
  }

  const poe = new Map();
  const poeBlocks = [...blocks(replies.poe, 'interface-information-detail'), ...blocks(replies.poe, 'interface-information')];
  for (const b of poeBlocks) {
    const name = tag(b, 'interface-name');
    if (!name || !PHYSICAL.test(name)) continue;
    const enabled = tag(b, 'interface-enabled');
    const status = /disabled/i.test(enabled || '') ? 'disabled' : poeStatus(tag(b, 'interface-status'));
    if (!status) continue;
    const cls = tag(b, 'interface-class');
    poe.set(normalizePortName(name), {
      status, pdClass: /^\d$/.test(cls || '') && status === 'delivering' ? cls : null, powerW: watts(tag(b, 'interface-power')),
    });
  }

  const bindings = [];
  for (const b of blocks(replies.dhcp, 'dhcp-security-binding')) {
    const mac = normalizeMac(tag(b, 'mac-address'));
    const ip = tag(b, 'ip-address');
    const port = unit(tag(b, 'interface-name'));
    // Junos names the VLAN here; only an all-digit value is an id.
    const vlanText = tag(b, 'vlan-id') || '';
    if (!mac || !IPV4.test(ip || '')) continue;
    bindings.push({
      mac, ip, vlan: /^\d+$/.test(vlanText) ? Number(vlanText) : null, port: port || null,
    });
  }

  return {
    observations: toObservations(parseMacTable(replies.macs), ifaces), infraPorts: new Set(), arp, ifaces, poe, bindings,
    // null when spanning tree wasn't read: the stored state is kept.
    stp: parseJunosStp(replies.stp),
  };
}

module.exports = { parseJunosClientTables };
