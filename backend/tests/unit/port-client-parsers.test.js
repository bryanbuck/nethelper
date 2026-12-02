/**
 * Port Identity client-table parsers for the CLI/XML platforms
 * (services/ports/parsers/): AOS-S and Junos against live captures, IOS
 * against Cisco's documented output (spec-derived) plus the two live 3560E
 * tables.
 */
const fs = require('fs');
const path = require('path');
const { parseAosSClientTables } = require('../../src/services/ports/parsers/aos-s-clients');
const { parseJunosClientTables } = require('../../src/services/ports/parsers/junos-clients');
const { parseIosClientTables } = require('../../src/services/ports/parsers/ios-clients');
const { isCliError, rulerRows, poeStatus } = require('../../src/services/ports/parsers/client-common');

const read = (...parts) => fs.readFileSync(path.join(__dirname, '../fixtures', ...parts), 'utf8');
const aosS = (name) => read('aos-s-live', 'port-clients', name);
const junos = (name) => read('junos-live', 'port-clients', name);

describe('client-common', () => {
  test('isCliError: empty output and each dialect\'s refusal, never a real table', () => {
    expect(isCliError('')).toBe(true);
    expect(isCliError('Invalid input: mac-address')).toBe(true);
    expect(isCliError('                    ^\n% Invalid input detected at \'^\' marker.')).toBe(true);
    expect(isCliError('syntax error, expecting <command>.')).toBe(true);
    expect(isCliError(aosS('show-mac-address.txt'))).toBe(false);
    expect(isCliError(aosS('show-dhcp-snooping-binding.txt'))).toBe(false);
  });

  test('rulerRows reads cells by the dashed ruler and stops at a blank line', () => {
    const rows = rulerRows(aosS('show-interfaces-status.txt'));
    expect(rows).toHaveLength(10);
    expect(rows[2]).toEqual(['3', '', 'Up', 'Auto', '1000FDx', '100/1000T', '110', '101']);
    expect(rulerRows('no table here')).toEqual([]);
  });

  test('poeStatus maps every platform\'s words to one vocabulary', () => {
    expect(['Delivering', 'ON', 'on'].map(poeStatus)).toEqual(['delivering', 'delivering', 'delivering']);
    expect(['Searching', 'OFF', 'off'].map(poeStatus)).toEqual(['searching', 'searching', 'searching']);
    expect(['Disabled', 'Other Fault', 'power-deny', 'faulty'].map(poeStatus)).toEqual(['disabled', 'fault', 'fault', 'fault']);
    expect(poeStatus('n/a')).toBeNull();
  });
});

describe('AOS-S (live 2930F, WC.16.11)', () => {
  const tables = {
    macs: aosS('show-mac-address.txt'),
    arp: aosS('show-arp.txt'),
    status: aosS('show-interfaces-status.txt'),
    names: aosS('show-name.txt'),
    trunks: aosS('show-trunks.txt'),
    poe: aosS('show-power-over-ethernet-brief.txt'),
    dhcp: aosS('show-dhcp-snooping-binding.txt'),
  };

  test('MAC table, ARP, ports with link state and untagged VLAN, PoE', () => {
    const r = parseAosSClientTables(tables);
    expect(r.observations).toHaveLength(12);
    expect(r.observations.filter((o) => o.port === '7')).toHaveLength(4);
    expect(r.observations.find((o) => o.port === '1')).toMatchObject({ vlan: 254, sources: ['mac-table'] });
    expect(r.observations.every((o) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(o.mac))).toBe(true);
    expect(r.arp).toHaveLength(7);
    expect(r.arp[0]).toMatchObject({ ip: '10.20.1.20', port: '7' });
    expect(r.ifaces.ports.size).toBe(10);
    expect(r.ifaces.ports.get('6')).toMatchObject({ type: 'system', linkUp: false, native: 101 });
    expect(r.ifaces.ports.get('8')).toMatchObject({ linkUp: true, native: null }); // tagged only
    expect(r.poe.size).toBe(8);
    expect(r.poe.get('1')).toEqual({ status: 'searching', pdClass: null, powerW: 0 });
    expect(r.bindings).toEqual([]);
    expect(r.ifaces.lagOf.size).toBe(0);
  });

  test('trunk groups, port names and DHCP snooping bindings', () => {
    const r = parseAosSClientTables({
      ...tables,
      macs: `${tables.macs.trimEnd()}\n  aabbcc-000001     Trk1                            101`,
      names: tables.names.replace(/^ {2}3 {5}100\/1000T {2}\s*$/m, '  3     100/1000T  Room 214 printer, second floor'),
      trunks: `${tables.trunks.trimEnd()}\n  9      | uplink-a                         100/1000T  | Trk1  LACP    \n  10     |                                  100/1000T  | Trk1  LACP    `,
      dhcp: `${tables.dhcp.trimEnd()}\n  aabbcc-000002     10.20.1.77      101  3         85000`,
    });
    expect(r.ifaces.ports.get('3').description).toBe('Room 214 printer, second floor');
    expect([...r.ifaces.lagOf]).toEqual([['9', 'Trk1'], ['10', 'Trk1']]);
    expect(r.ifaces.ports.get('trk1')).toMatchObject({ port: 'Trk1', type: 'lag' });
    expect(r.observations.find((o) => o.port === 'Trk1')).toMatchObject({ mac: 'aa:bb:cc:00:00:01' });
    expect(r.bindings).toEqual([{ mac: 'aa:bb:cc:00:00:02', ip: '10.20.1.77', vlan: 101, port: '3' }]);
  });

  test('a refused MAC table is an error; the optional tables may be missing', () => {
    expect(() => parseAosSClientTables({ ...tables, macs: 'Invalid input: mac-address' })).toThrow(/MAC address table/);
    const r = parseAosSClientTables({ macs: tables.macs, status: 'Invalid input: status', poe: 'Invalid input: power-over-ethernet' });
    expect(r.observations).toHaveLength(12);
    expect(r.ifaces).toBeNull();
    expect(r.poe.size).toBe(0);
  });
});

describe('Junos (live EX4000, 24.4R2)', () => {
  const netconf = {
    macs: junos('ethernet-switching-table.xml'),
    arp: junos('arp-table.xml'),
    interfaces: junos('interfaces-terse.xml'),
    descriptions: junos('interfaces-descriptions.xml'),
    poe: junos('poe-interface.xml'),
    dhcp: junos('dhcp-security-binding.xml'),
  };

  test('NETCONF replies: switching table with VLAN ids, ARP with the physical port, revenue ports only', () => {
    const r = parseJunosClientTables(netconf);
    expect(r.observations).toEqual([expect.objectContaining({ port: 'ge-0/0/11', vlan: 1, sources: ['mac-table'] })]);
    expect(r.arp).toEqual([expect.objectContaining({ ip: '10.20.10.1', port: 'ge-0/0/11' })]);
    const names = [...r.ifaces.ports.values()].map((p) => p.port);
    expect(names).toHaveLength(12);
    expect(names.every((n) => /^(ge|mge|xe)-0\/0\/\d+$/.test(n))).toBe(true); // no pfe/gr/irb/vme
    expect(r.ifaces.ports.get('ge-0/0/11')).toMatchObject({ linkUp: true, adminUp: true });
    expect(r.ifaces.ports.get('mge-0/0/0')).toMatchObject({ linkUp: false });
    expect(r.poe.get('mge-0/0/0')).toEqual({ status: 'searching', pdClass: null, powerW: 0 });
    expect(r.bindings).toEqual([]);
  });

  test('the CLI\'s "| display xml" output parses the same', () => {
    const cli = parseJunosClientTables({
      macs: junos('cli-ethernet-switching-table.xml'), arp: junos('cli-arp-table.xml'), interfaces: junos('cli-interfaces-terse.xml'),
    });
    const viaNetconf = parseJunosClientTables(netconf);
    expect(cli.observations).toEqual(viaNetconf.observations);
    expect(cli.arp).toEqual(viaNetconf.arp);
    expect([...cli.ifaces.ports.keys()]).toEqual([...viaNetconf.ifaces.ports.keys()]);
  });

  test('LAG members, port descriptions, a powered port, bindings, and non-ELS element names (spec-derived)', () => {
    const r = parseJunosClientTables({
      macs: `<rpc-reply><l2ng-l2ald-rtb-macdb><l2ng-l2ald-mac-entry-vlan><l2ng-l2-vlan-id>20</l2ng-l2-vlan-id>
        <l2ng-mac-entry><l2ng-l2-mac-address>00:11:22:33:44:55</l2ng-l2-mac-address><l2ng-l2-mac-flags>D</l2ng-l2-mac-flags><l2ng-l2-mac-logical-interface>ae0.0</l2ng-l2-mac-logical-interface></l2ng-mac-entry>
        <l2ng-mac-entry><l2ng-l2-mac-address>00:11:22:33:44:66</l2ng-l2-mac-address><l2ng-l2-mac-flags>D,R</l2ng-l2-mac-flags><l2ng-l2-mac-logical-interface>vtep.32769</l2ng-l2-mac-logical-interface></l2ng-mac-entry>
        </l2ng-l2ald-mac-entry-vlan></l2ng-l2ald-rtb-macdb>
        <ethernet-switching-table><mac-table-entry><mac-vlan>v30</mac-vlan><mac-vlan-tag>30</mac-vlan-tag><mac-address>00:11:22:33:44:77</mac-address><mac-type>Learn</mac-type><mac-interfaces-list><mac-interfaces>ge-0/0/3.0</mac-interfaces></mac-interfaces-list></mac-table-entry>
        <mac-table-entry><mac-vlan>v30</mac-vlan><mac-address>*</mac-address><mac-type>Flood</mac-type><mac-interfaces-list><mac-interfaces>All-members</mac-interfaces></mac-interfaces-list></mac-table-entry></ethernet-switching-table></rpc-reply>`,
      interfaces: `<rpc-reply><interface-information>
        <physical-interface><name>ge-0/0/1</name><admin-status>up</admin-status><oper-status>up</oper-status><description>to core</description>
          <logical-interface><name>ge-0/0/1.0</name><description>unit text</description><address-family><address-family-name>aenet</address-family-name><ae-bundle-name>ae0.0</ae-bundle-name></address-family></logical-interface></physical-interface>
        <physical-interface><name>ae0</name><admin-status>up</admin-status><oper-status>up</oper-status></physical-interface>
        <physical-interface><name>ge-0/0/3</name><admin-status>down</admin-status><oper-status>down</oper-status></physical-interface>
        </interface-information></rpc-reply>`,
      descriptions: '<rpc-reply><interface-information><physical-interface><name>ge-0/0/3</name><description>Lobby &amp; kiosk</description></physical-interface></interface-information></rpc-reply>',
      poe: '<rpc-reply><poe><interface-information><interface-name>ge-0/0/3</interface-name><interface-enabled>Enabled</interface-enabled><interface-status>ON</interface-status><interface-power>4.9W</interface-power><interface-class>2</interface-class></interface-information></poe></rpc-reply>',
      dhcp: '<rpc-reply><dhcp-security-binding><dhcp-security-entries><dhcp-security-binding><ip-address>10.0.30.5</ip-address><mac-address>00:11:22:33:44:77</mac-address><vlan-id>v30</vlan-id><interface-name>ge-0/0/3.0</interface-name></dhcp-security-binding></dhcp-security-entries></dhcp-security-binding></rpc-reply>',
    });
    expect(r.observations.map((o) => [o.port, o.vlan])).toEqual([['ae0', 20], ['ge-0/0/3', 30]]);
    expect([...r.ifaces.lagOf]).toEqual([['ge-0/0/1', 'ae0']]);
    expect(r.ifaces.ports.get('ae0').type).toBe('lag');
    expect(r.ifaces.ports.get('ge-0/0/1').description).toBe('to core');
    expect(r.ifaces.ports.get('ge-0/0/3')).toMatchObject({ description: 'Lobby & kiosk', adminUp: false });
    expect(r.poe.get('ge-0/0/3')).toEqual({ status: 'delivering', pdClass: '2', powerW: 4.9 });
    expect(r.bindings).toEqual([{ mac: '00:11:22:33:44:77', ip: '10.0.30.5', vlan: null, port: 'ge-0/0/3' }]);
  });

  test('a CLI error instead of XML is an error', () => {
    expect(() => parseJunosClientTables({ macs: 'error: syntax error: ethernet-switching' })).toThrow(/switching table/);
  });
});

describe('Cisco IOS / IOS-XE (spec-derived; status and PoE tables live from a 3560E)', () => {
  const macs = `          Mac Address Table
-------------------------------------------

Vlan    Mac Address       Type        Ports
----    -----------       --------    -----
 All    0100.0ccc.cccc    STATIC      CPU
 All    ffff.ffff.ffff    STATIC      CPU
   1    a8b1.d400.0001    DYNAMIC     Te0/1
  10    0011.2233.4455    DYNAMIC     Gi0/5
  20    0011.2233.4455    DYNAMIC     Gi0/5
  10    0011.2233.4466    STATIC      Gi0/6
  10    0011.2233.4477    DYNAMIC     Po1
  10    0100.5e00.0001    STATIC      Gi0/5,Gi0/6
Total Mac Addresses for this criterion: 8`;
  const arp = `Protocol  Address          Age (min)  Hardware Addr   Type   Interface
Internet  10.0.10.1               -   a8b1.d400.0041  ARPA   Vlan10
Internet  10.0.10.25             12   0011.2233.4455  ARPA   Vlan10
Internet  10.0.10.99              0   Incomplete      ARPA`;
  const etherchannel = `Number of channel-groups in use: 1
Number of aggregators:           1

Group  Port-channel  Protocol    Ports
------+-------------+-----------+-----------------------------------------------
1      Po1(SU)         LACP      Gi0/23(P)   Gi0/24(P)`;
  const descriptions = `Interface                      Status         Protocol Description
Gi0/5                          up             up       Front desk phone and the PC behind it
Gi0/6                          down           down     `;
  const dhcp = `MacAddress          IpAddress        Lease(sec)  Type           VLAN  Interface
------------------  ---------------  ----------  -------------  ----  --------------------
00:11:22:33:44:66   10.0.10.26       86300       dhcp-snooping   10    GigabitEthernet0/6
Total number of bindings: 1`;
  const tables = {
    macs, arp, etherchannel, descriptions, dhcp,
    status: read('ios-live', 'show-interfaces-status.txt'),
    poe: read('ios-live', 'show-power-inline.txt'),
  };

  test('MAC table: CPU and multi-port entries dropped, port-security statics kept, one row per (port, MAC)', () => {
    const r = parseIosClientTables(tables);
    expect(r.observations.map((o) => [o.port, o.mac, o.vlan])).toEqual([
      ['Te0/1', 'a8:b1:d4:00:00:01', 1],
      ['Gi0/5', '00:11:22:33:44:55', 10], // untagged VLAN 10 wins over 20
      ['Gi0/6', '00:11:22:33:44:66', 10],
      ['Po1', '00:11:22:33:44:77', 10],
    ]);
  });

  test('the 4500/6500 layout (leading *, extra columns) and IOS-XE long names', () => {
    const r = parseIosClientTables({
      macs: `  vlan   mac address     type    learn     age              ports
------+----------------+--------+-----+----------+--------------------------
*  100  0011.2233.4455   dynamic  Yes          5   Gi1/0/1
   100  0011.2233.4466   static   No           -   Router`,
    });
    expect(r.observations).toEqual([expect.objectContaining({ port: 'Gi1/0/1', vlan: 100 })]);
    expect(r.ifaces).toBeNull();
  });

  test('ARP, ports from the live status table, whole descriptions, LAG members', () => {
    const r = parseIosClientTables(tables);
    expect(r.arp).toEqual([
      { ip: '10.0.10.1', mac: 'a8:b1:d4:00:00:41', port: null },
      { ip: '10.0.10.25', mac: '00:11:22:33:44:55', port: null },
    ]);
    expect(r.ifaces.ports.get('gi0/1')).toMatchObject({ port: 'Gi0/1', description: 'Port 1', adminUp: false, linkUp: false, native: 1 });
    expect(r.ifaces.ports.get('gi0/2')).toMatchObject({ adminUp: true, linkUp: false, native: null }); // routed
    expect(r.ifaces.ports.get('gi0/5')).toMatchObject({ description: 'Front desk phone and the PC behind it', native: 10 });
    expect([...r.ifaces.lagOf]).toEqual([['gi0/23', 'Po1'], ['gi0/24', 'Po1']]);
    expect(r.ifaces.ports.get('po1').type).toBe('lag');
  });

  test('PoE from the live table, and a powered port', () => {
    const r = parseIosClientTables({
      ...tables,
      poe: `${tables.poe}\nGi0/5     auto   on         6.3     IP Phone 7962       2     15.4 \nGi0/6     off    off        0.0     n/a                 n/a   15.4 `,
    });
    expect(r.poe.get('gi0/1')).toEqual({ status: 'searching', pdClass: null, powerW: 0 });
    expect(r.poe.get('gi0/5')).toEqual({ status: 'delivering', pdClass: '2', powerW: 6.3 });
    expect(r.poe.get('gi0/6')).toMatchObject({ status: 'disabled' });
  });

  test('DHCP snooping bindings; a refused MAC table is an error', () => {
    expect(parseIosClientTables(tables).bindings).toEqual([{ mac: '00:11:22:33:44:66', ip: '10.0.10.26', vlan: 10, port: 'GigabitEthernet0/6' }]);
    expect(() => parseIosClientTables({ macs: "% Invalid input detected at '^' marker." })).toThrow(/MAC address table/);
  });
});

describe('Cisco IOS, live 3560E (IOS 15.0(1)SE2, 2026-11-30)', () => {
  const ios = (name) => read('ios-live', `${name}.txt`);
  const live = {
    macs: ios('show-mac-address-table'),
    arp: ios('show-ip-arp'),
    status: ios('show-interfaces-status'),
    descriptions: ios('show-interfaces-description'),
    etherchannel: ios('show-etherchannel-summary'),
    poe: ios('show-power-inline'),
    dhcp: ios('show-ip-dhcp-snooping-binding'),
  };

  test('every learned MAC on its port, the CPU entries left out', () => {
    const r = parseIosClientTables(live);
    // 63 entries: 20 "All … CPU" left out, and one row per (port, MAC) for MACs
    // seen in several VLANs on the uplink.
    expect(r.observations).toHaveLength(37);
    expect(new Set(r.observations.map((o) => o.port))).toEqual(new Set(['Te0/1', 'Gi0/6']));
    expect(r.observations.find((o) => o.port === 'Gi0/6')).toMatchObject({ vlan: 10, sources: ['mac-table'] });
  });

  test('DHCP snooping on, a phone re-plugged on Gi0/12 (2026-12-02): one binding, upper-case MAC, full port name', () => {
    const r = parseIosClientTables({ ...live, dhcp: ios('show-ip-dhcp-snooping-binding-phone') });
    expect(r.bindings).toEqual([{ mac: '1c:17:d3:00:01:00', ip: '10.0.0.145', vlan: 10, port: 'GigabitEthernet0/12' }]);
  });

  test('a powered IP phone: PoE delivering, class 4, 14.4 W', () => {
    const r = parseIosClientTables({ ...live, poe: ios('show-power-inline-phone') });
    expect(r.poe.get('gi0/12')).toEqual({ status: 'delivering', pdClass: '4', powerW: 14.4 });
  });

  test('ARP with its own SVI and routed-port entries, LAG members, whole descriptions, no bindings', () => {
    const r = parseIosClientTables(live);
    expect(r.arp).toHaveLength(9);
    expect([...r.ifaces.lagOf]).toEqual([['gi0/23', 'Po1'], ['gi0/24', 'Po1']]);
    expect(r.ifaces.ports.get('gi0/17').description).toBe('Note: Was not providing PoE.. possible bad port');
    expect(r.ifaces.ports.get('te0/1')).toMatchObject({ linkUp: true, description: 'Trunk to Switch2' });
    expect(r.bindings).toEqual([]);
  });
});
