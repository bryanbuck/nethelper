/**
 * Junos spanning tree per port (ports/stp.js shape), from
 * <get-stp-interface-information/> over NETCONF or
 * `show spanning-tree interface | display xml` over SSH. Checked on an
 * EX4000-12MP (24.4R2, RSTP, Mist-managed) on 2026-12-10 with a loop cable
 * between two ports: a backup port, and BPDU protection on an edge port
 * (fixtures in tests/fixtures/junos-live/stp/).
 *
 *   stp-instance { instance-id, stp-interfaces { stp-interface-entry {
 *     interface-name ge-0/0/7, port-state FWD|BLK, port-role DESG|ROOT|ALT|BKUP|DIS
 *   } } }
 *
 * A guard names itself inside the role: "DIS (Bpdu-Incon)" (the detail form
 * says "Disabled (Bpdu-Inconsistent)"); Loop and Root protection the same way.
 *
 * With spanning tree off (`set protocols rstp disable`, or no rstp at all;
 * same switch, 2026-12-11) the reply is not an rpc-error but
 * <output>Spanning-tree is not enabled at global level.</output>: a read with
 * no ports held (an empty map), so stored blocks and guard alerts clear.
 */

const { addStp, reasonFrom } = require('../stp');

const ROLES = {
  desg: 'Designated', root: 'Root', alt: 'Alternate', bkup: 'Backup', dis: 'Disabled', mstr: 'Master',
};

const pattern = (name, flags) => new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}>`, flags);
const tag = (xml, name) => {
  const m = pattern(name).exec(xml);
  return m ? m[1].trim() : null;
};
const blocks = (xml, name) => [...String(xml || '').matchAll(pattern(name, 'g'))].map((m) => m[1]);
const hasXml = (text) => /<[\w.:-]+[\s>]/.test(String(text || ''));

/**
 * @param {string} xml  the rpc-reply (or CLI `| display xml`)
 * @returns {Map|null} port key -> stp; null when the reply carries no XML
 *   (an rpc-error, the CLI's error text)
 */
function parseJunosStp(xml) {
  if (!hasXml(xml) || /<(?:[\w.-]+:)?rpc-error[\s>]/.test(xml)) return null;
  const ports = new Map();
  const instances = blocks(xml, 'stp-instance');
  for (const inst of instances.length ? instances : [xml]) {
    const id = tag(inst, 'instance-id');
    for (const e of blocks(inst, 'stp-interface-entry')) {
      const name = tag(e, 'interface-name');
      const roleText = tag(e, 'port-role') || '';
      const m = /^(\w+)\s*(?:\(([^)]*)\))?/.exec(roleText);
      const reasons = m?.[2] ? [reasonFrom(m[2])] : [];
      addStp(ports, String(name || '').replace(/\.\d+$/, ''), {
        state: tag(e, 'port-state'),
        role: m ? ROLES[m[1].toLowerCase()] || m[1] : null,
        reasons,
        instance: id != null ? `instance ${id}` : null,
      });
    }
  }
  return ports;
}

module.exports = { parseJunosStp };
