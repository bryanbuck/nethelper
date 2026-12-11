/**
 * The VLAN overlay's edge (vlan-edge.js): access ports and wired clients per
 * switch and VLAN, past the links to other network gear.
 */
const { makeVlanSnapshot } = require('../../src/services/topology/vlan-membership');
const { deviceEdge } = require('../../src/services/topology/vlan-edge');
const { buildGraph } = require('../../src/services/topology/graph');

const vl = (...ids) => ids.map((id) => ({ id, name: `v${id}` }));
const access = (port, vlan) => ({ port, mode: 'access', untagged: vlan, tagged: [] });
const trunk = (port, untagged, tagged) => ({ port, mode: 'trunk', untagged, tagged });

const devices = [
  { id: 'core', name: 'core', type: 'switch', macAddress: 'aa:00:00:00:00:01' },
  { id: 'sw1', name: 'sw1', type: 'switch', macAddress: 'aa:00:00:00:00:02' },
  { id: 'cam', name: 'Lobby camera', type: 'endpoint', macAddress: 'cc:00:00:00:00:01' },
];
const links = [
  {
    deviceId: 'core', localPort: '1/1/1', remoteChassisId: 'aa:00:00:00:00:02', remoteMac: 'aa:00:00:00:00:02', remotePortId: '1/1/49', source: 'lldp',
  },
  // An IP phone on sw1: an LLDP neighbor, but at the edge.
  {
    deviceId: 'sw1', localPort: '1/1/5', remoteChassisId: 'dd:00:00:00:00:01', remoteMac: 'dd:00:00:00:00:01', remotePortId: 'eth0', remoteSysName: 'phone-101', remoteCapabilities: ['telephone'], source: 'lldp',
  },
];
const states = [
  {
    deviceId: 'core',
    status: 'ok',
    vlanSource: 'AOS-CX REST',
    // 1/1/1 is an access port in VLAN 10 that leads to sw1: not an edge port.
    vlans: makeVlanSnapshot({ vlans: vl(1, 10, 20), ports: [access('1/1/1', 10), access('1/1/2', 20)], routed: [{ vlan: 10 }] }),
  },
  {
    deviceId: 'sw1',
    status: 'ok',
    vlanSource: 'AOS-CX REST',
    vlans: makeVlanSnapshot({
      vlans: vl(1, 10, 20),
      ports: [trunk('1/1/49', 1, [10, 20]), access('1/1/2', 10), access('1/1/3', 10), access('1/1/4', 20), trunk('1/1/5', 10, [20])],
    }),
  },
];
const edge = {
  clients: [
    { deviceId: 'sw1', port: '1/1/2', vlan: 10, count: 1 },
    { deviceId: 'sw1', port: '1/1/5', vlan: 10, count: 1 }, // the PC behind the phone
    { deviceId: 'sw1', port: '1/1/5', vlan: 20, count: 1 }, // the phone, voice VLAN
    { deviceId: 'sw1', port: '1/1/49', vlan: 10, count: 7 }, // stale rows on the uplink: left out
    { deviceId: 'sw1', port: '1/1/9', vlan: null, count: 2 }, // VLAN unknown: left out
  ],
  clientReads: new Set(['sw1']),
  watched: [{ id: 'cam', name: 'Lobby camera', switchId: 'sw1', port: '1/1/3', vlan: 10 }],
};

describe('VLAN edge', () => {
  const graph = buildGraph({ devices, links, states, edge });
  const node = (id) => graph.nodes.find((n) => n.id === `device:${id}`);
  const at = (id, vlan) => node(id).data.vlans.edge.find((e) => e.vlan === vlan);

  test('access ports per VLAN, leaving out the port that leads to another switch', () => {
    expect(node('core').data.vlans.edge).toEqual([
      { vlan: 20, ports: 1, accessPorts: 1, trunkPorts: 0, clients: 0, watched: [] },
    ]);
    expect(node('core').data.vlans.edgeSources).toEqual({ ports: true, clients: false });
  });

  test('clients by the VLAN the switch learned them on, behind a phone too; not on the uplink', () => {
    // 1/1/5 is a trunk to the phone (a host neighbor): edge for both its VLANs.
    expect(at('sw1', 10)).toEqual({
      vlan: 10, ports: 3, accessPorts: 2, trunkPorts: 1, clients: 2, watched: [{ id: 'cam', name: 'Lobby camera', port: '1/1/3' }],
    });
    expect(at('sw1', 20)).toMatchObject({
      ports: 2, accessPorts: 1, trunkPorts: 1, clients: 1,
    });
    expect(node('sw1').data.vlans.edgeSources).toEqual({ ports: true, clients: true });
  });

  test('per-VLAN totals on graph.vlans; a VLAN that is only carried has none', () => {
    // The phone on 1/1/5 takes VLANs 10 and 20 from its port, managed on 10.
    expect(graph.vlans.find((v) => v.id === 10).edge).toEqual({
      devices: 1, ports: 3, clients: 2, watched: 1, inferred: 1, managed: 1,
    });
    expect(graph.vlans.find((v) => v.id === 20).edge).toEqual({
      devices: 2, ports: 3, clients: 1, watched: 0, inferred: 1, managed: 0,
    });
    expect(graph.vlans.find((v) => v.id === 1).edge).toEqual({
      devices: 0, ports: 0, clients: 0, watched: 0, inferred: 0, managed: 0,
    });
  });

  test('without edge input the graph still builds, with port counts only', () => {
    const plain = buildGraph({ devices, links, states });
    const sw1 = plain.nodes.find((n) => n.id === 'device:sw1');
    expect(sw1.data.vlans.edgeSources).toEqual({ ports: true, clients: false });
    expect(sw1.data.vlans.edge.find((e) => e.vlan === 10)).toMatchObject({ accessPorts: 2, clients: 0 });
  });

  test('deviceEdge with no data is empty', () => {
    expect(deviceEdge(null)).toEqual([]);
  });
});

describe('trunks to hosts', () => {
  const snap = makeVlanSnapshot({
    vlans: vl(1, 10, 20, 30),
    ports: [trunk('1/1/28', 1, [10, 20]), trunk('1/1/30', 1, [30]), { port: '1/1/31', mode: 'trunk', untagged: 1, tagged: [], allTagged: true }],
  });

  test('a trunk with a client on it counts for every VLAN it passes; an unused trunk does not', () => {
    const edges = deviceEdge(snap, new Set(), [{ port: '1/1/28', vlan: 1, count: 4 }]);
    expect(edges.map((e) => [e.vlan, e.trunkPorts, e.ports, e.clients])).toEqual([[1, 1, 1, 4], [10, 1, 1, 0], [20, 1, 1, 0]]);
  });

  test('a host neighbor marks the trunk too; "allowed all" expands to the switch\'s VLANs', () => {
    const edges = deviceEdge(snap, new Set(), [], [], new Set(['1/1/31']));
    expect(edges.map((e) => e.vlan)).toEqual([1, 10, 20, 30]);
  });
});

describe('VLANs inferred from the switch port (APs on a trunk)', () => {
  const apDevices = [
    { id: 'core', name: 'Sw-CoreA', type: 'switch', macAddress: 'aa:00:00:00:00:01' },
    { id: 'ap11', name: 'AP11', type: 'access_point', macAddress: '74:9e:75:ca:2b:1a', ipAddress: '192.168.9.26' },
  ];
  const apLinks = [
    {
      deviceId: 'core', localPort: '1/1/20', remoteChassisId: '74:9e:75:ca:2b:1a', remoteMac: '74:9e:75:ca:2b:1a', remotePortId: '74:9e:75:ca:2b:1a', source: 'lldp',
    },
    {
      deviceId: 'ap11', localPort: 'eth0', remoteChassisId: 'aa:00:00:00:00:01', remoteMac: 'aa:00:00:00:00:01', remoteSysName: 'Sw-CoreA', remotePortId: '1/1/20', source: 'cloud',
    },
  ];
  const apStates = [{
    deviceId: 'core',
    status: 'ok',
    vlanSource: 'AOS-CX REST',
    vlanCollectedAt: new Date('2026-12-07T12:00:00Z'),
    vlans: makeVlanSnapshot({
      vlans: [{ id: 9, name: 'mgmt' }, ...vl(10, 11, 20)],
      ports: [trunk('1/1/20', 9, [9, 10, 20])],
      routed: [{ vlan: 9, ip: '192.168.9.2/24' }, { vlan: 11, ip: '192.168.11.2/24' }],
    }),
  }];

  test('the AP takes the port\'s VLANs; management VLAN from the MAC table and its subnet', () => {
    const graph = buildGraph({
      devices: apDevices,
      links: apLinks,
      states: apStates,
      edge: { sightings: [{ deviceId: 'core', port: '1/1/20', mac: '74:9e:75:ca:2b:1a', vlan: 9 }] },
    });
    const ap = graph.nodes.find((n) => n.id === 'device:ap11');
    expect(ap.data.vlans).toMatchObject({
      ids: [9, 10, 20],
      source: 'the switch port it is on',
      inferred: {
        from: [{ node: 'device:core', name: 'Sw-CoreA', port: '1/1/20' }],
        management: { vlan: 9, by: ['mac-table', 'subnet'] },
      },
    });
    // The link is judged like any other now, and the AP is no edge of its own.
    const edge = graph.edges[0];
    expect(edge.vlans.carried).toEqual([9, 10, 20]);
    expect(graph.vlans.find((v) => v.id === 9).devices).toEqual(['device:core', 'device:ap11']);
    expect(graph.vlans.find((v) => v.id === 11).devices).toEqual(['device:core']);
    expect(ap.data.vlans.edge).toBeUndefined();
    expect(graph.vlans.find((v) => v.id === 9).edge).toMatchObject({ devices: 0, inferred: 1, managed: 1 });
    expect(graph.vlans.find((v) => v.id === 10).edge).toMatchObject({ inferred: 1, managed: 0 });
  });

  test('without a sighting the subnet decides; without either, the native VLAN', () => {
    const graph = buildGraph({ devices: apDevices, links: apLinks, states: apStates });
    expect(graph.nodes.find((n) => n.id === 'device:ap11').data.vlans.inferred.management).toEqual({ vlan: 9, by: ['subnet'] });
    const noIp = buildGraph({ devices: apDevices.map((d) => ({ ...d, ipAddress: null })), links: apLinks, states: apStates });
    expect(noIp.nodes.find((n) => n.id === 'device:ap11').data.vlans.inferred.management).toEqual({ vlan: 9, by: ['native'] });
  });

  test('a switch is never inferred from its neighbor\'s port', () => {
    const graph = buildGraph({
      devices: apDevices.map((d) => (d.id === 'ap11' ? { ...d, type: 'switch' } : d)),
      links: apLinks,
      states: apStates,
    });
    expect(graph.nodes.find((n) => n.id === 'device:ap11').data.vlans).toBeNull();
  });
});

describe('which neighbors take VLANs from the port', () => {
  test('a phone does; a neighbor that announces nothing does not', () => {
    const graph = buildGraph({
      devices,
      links: [...links, {
        deviceId: 'sw1', localPort: '1/1/4', remoteChassisId: 'ee:00:00:00:00:01', remoteMac: 'ee:00:00:00:00:01', remotePortId: 'p1', source: 'lldp',
      }],
      states,
    });
    const ghost = (mac) => graph.nodes.find((n) => n.kind === 'ghost' && n.data.macAddress === mac);
    expect(ghost('dd:00:00:00:00:01').data.vlans).toMatchObject({ ids: [10, 20], inferred: { management: { vlan: 10, by: ['native'] } } });
    expect(ghost('ee:00:00:00:00:01').data.vlans).toBeUndefined();
  });
});
