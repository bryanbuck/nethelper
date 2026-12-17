'use strict';

const { comparePorts, portSortKey } = require('../../src/utils/port-order');

const sorted = (names) => [...names].sort(comparePorts);
const shuffled = (names) => [...names].reverse();

describe('port order', () => {
  it('a Junos switch with mixed media types sorts by position (EX4000-12MP)', () => {
    const order = ['mge-0/0/0', 'mge-0/0/1', 'mge-0/0/2', 'mge-0/0/3', 'ge-0/0/4', 'ge-0/0/5', 'ge-0/0/10', 'ge-0/0/11', 'xe-0/2/0', 'xe-0/2/1'];
    expect(sorted(shuffled(order))).toEqual(order);
  });

  it('Junos: Virtual Chassis members, channels and units by number; LAGs, then logical interfaces', () => {
    const order = ['ge-0/0/0', 'ge-0/0/0.10', 'et-0/0/1:0', 'et-0/0/1:1', 'ge-0/0/2', 'ge-0/0/2.0', 'xe-0/1/0', 'ge-1/0/0', 'ae0', 'ae1', 'em0', 'irb', 'lo0', 'vme'];
    expect(sorted(shuffled(order))).toEqual(order);
  });

  it('Cisco keeps types apart: Gi0/1 and Te0/1 are two ports', () => {
    expect(sorted(['Te0/2', 'Vlan10', 'Gi0/10', 'Po1', 'Te0/1', 'Gi0/2', 'Gi0/1']))
      .toEqual(['Gi0/1', 'Gi0/2', 'Gi0/10', 'Te0/1', 'Te0/2', 'Po1', 'Vlan10']);
    expect(sorted(['Te1/1/1', 'Gi1/0/10', 'Gi1/0/2', 'Port-channel2'])).toEqual(['Gi1/0/2', 'Gi1/0/10', 'Te1/1/1', 'Port-channel2']);
  });

  it('AOS-CX and AOS-S keep natural order, LAGs and logical interfaces after the ports', () => {
    expect(sorted(['mgmt', '1/1/10', 'lag1', 'vlan1', '1/1/2', 'loopback0', '1/1/1']))
      .toEqual(['1/1/1', '1/1/2', '1/1/10', 'lag1', 'loopback0', 'mgmt', 'vlan1']);
    expect(sorted(['Trk1', 'A2', '10', 'A1', '2', '1'])).toEqual(['1', '2', '10', 'A1', 'A2', 'Trk1']);
  });

  it('a list mixing vendors stays consistent: Junos names after the rest of their class', () => {
    const names = ['ge-0/0/1', 'Gi0/1', '1/1/1', 'h1', 'mge-0/0/0', 'ge-0/0/4', 'ae0', 'lag1'];
    const once = sorted(names);
    expect(once).toEqual(['1/1/1', 'Gi0/1', 'h1', 'mge-0/0/0', 'ge-0/0/1', 'ge-0/0/4', 'ae0', 'lag1']);
    expect(sorted(shuffled(names))).toEqual(once);
  });

  it('takes missing names without throwing', () => {
    expect(sorted([null, 'ge-0/0/1', undefined, '1/1/1'])).toEqual([null, '1/1/1', 'ge-0/0/1', undefined]);
    expect(portSortKey('xe-0/2/1.0')).toMatchObject({ cls: 0, numbers: [0, 2, 1, -1], unit: 0, type: 'xe' });
  });
});
