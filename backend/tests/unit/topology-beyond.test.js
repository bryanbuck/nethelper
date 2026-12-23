/** The way out of the network: what is read (wan-snapshot, parsers) and what the map draws from it (beyond.js). */
const { makeWanSnapshot, isPublicIp } = require('../../src/services/topology/wan-snapshot');
const { parseCxDefaultRoutes } = require('../../src/services/topology/parsers/aos-cx-routes');
const { parseMistNeighbors } = require('../../src/services/topology/parsers/mist');
const { buildGraph } = require('../../src/services/topology/graph');
const cx = require('../fixtures/aos-cx-live/default-route.json');
const mistStats = require('../fixtures/mist-live/stats-devices-allfields-online.json');

describe('reading', () => {
  test('AOS-CX: next hop, VRF and interface, from a live reply', () => {
    expect(parseCxDefaultRoutes(cx.router)).toEqual([{ vrf: 'default', nextHop: '192.168.252.1', interface: 'vlan252' }]);
    expect(parseCxDefaultRoutes({})).toEqual([]);
  });

  test('Mist: a device\'s gateway and public address, from live stats', () => {
    const wans = [...parseMistNeighbors({ stats: mistStats }).values()].map((e) => e.wan);
    expect(wans).toHaveLength(2);
    for (const wan of wans) {
      expect(wan).toMatchObject({ publicIp: '203.0.113.1', routes: [expect.objectContaining({ nextHop: '172.16.10.1' })] });
    }
  });

  test('a device that says nothing has no snapshot; repeats and 0.0.0.0 are dropped', () => {
    expect(makeWanSnapshot({ routes: [{ nextHop: '0.0.0.0' }, { nextHop: null }] })).toBeNull();
    expect(makeWanSnapshot({ routes: [{ nextHop: '10.0.0.1' }, { nextHop: '10.0.0.1' }] }).routes).toHaveLength(1);
  });

  test.each([
    ['203.0.113.1', true], ['8.8.8.8', true], ['10.1.1.1', false], ['172.31.0.1', false], ['172.32.0.1', true],
    ['192.168.1.1', false], ['100.64.0.1', false], ['169.254.1.1', false], ['', false], [null, false],
  ])('%s public: %s', (ip, expected) => expect(isPublicIp(ip)).toBe(expected));
});

const device = (id, extra = {}) => ({
  id, name: id, type: 'switch', vendor: 'aruba', platform: 'aos-cx', ipAddress: null, location: null, managementMode: 'direct', pingStatus: 'online', cloudStatus: 'offline', ...extra,
});
const state = (deviceId, wan, routed = []) => ({
  deviceId, status: 'ok', wan: wan && makeWanSnapshot(wan), vlans: { vlans: [], ports: {}, routed },
});
const via = (nextHop) => ({ routes: [{ nextHop }] });
const link = (deviceId, localPort, remote) => ({
  id: `${deviceId}-${localPort}`, deviceId, localPort, remotePortId: 'p', source: 'lldp', active: true, remoteCapabilities: [], ...remote,
});
const map = (input) => buildGraph({ links: [], states: [], clouds: [], ...input });
const lines = (graph) => graph.beyond.edges.map((e) => `${e.source} > ${e.target} (${e.how})`);

describe('drawing', () => {
  test('WAN uplinks: one line each to one Internet, with their state', () => {
    const graph = map({
      devices: [device('gw', { type: 'gateway' })],
      states: [state('gw', { uplinks: [{ name: 'wan0', kind: 'internet', up: false }, { name: 'lte', kind: 'lte', up: true }] })],
    });
    expect(graph.beyond.nodes).toEqual([{ id: 'cloud:internet', kind: 'cloud', data: { name: 'Internet', cloud: 'internet', manual: false } }]);
    expect(graph.beyond.edges).toEqual([
      expect.objectContaining({ target: 'device:gw', how: 'uplink', name: 'lte', kind: 'lte', up: true }),
      expect.objectContaining({ target: 'device:gw', how: 'uplink', name: 'wan0', up: false }),
    ]);
  });

  test('a next hop that is nowhere on the map: Internet with evidence, else Unknown network', () => {
    const at = (extra, wan = via('192.168.252.1')) => lines(map({ devices: [device('core', extra)], states: [state('core', wan)] }));
    expect(at({})).toEqual(['cloud:unknown > device:core (route)']);
    expect(at({ managementMode: 'cloud', cloudStatus: 'online' })).toEqual(['cloud:internet > device:core (route)']);
    expect(at({ managementMode: 'cloud' })).toEqual(['cloud:unknown > device:core (route)']);
    expect(at({}, via('8.8.8.8'))).toEqual(['cloud:internet > device:core (route)']);
    expect(at({}, { ...via('10.0.0.1'), publicIp: '203.0.113.9' })).toEqual(['cloud:internet > device:core (route)']);
  });

  test('a next hop on the map is named, by routed interface too, and draws nothing', () => {
    const graph = map({
      devices: [device('access'), device('core')],
      states: [state('access', via('10.0.0.1')), state('core', null, [{ vlan: 10, ip: '10.0.0.1/24' }])],
    });
    expect(graph.nodes.find((n) => n.id === 'device:access').data.wan.routes[0].via).toEqual([{ id: 'device:core', name: 'core' }]);
    expect(graph.beyond).toEqual({ nodes: [], edges: [] });
  });

  test('two devices holding the next hop: both named, no line guessed', () => {
    const graph = map({
      devices: [device('access'), device('a', { ipAddress: '10.0.0.1' }), device('b', { ipAddress: '10.0.0.1' })],
      states: [state('access', via('10.0.0.1'))],
    });
    expect(graph.nodes.find((n) => n.id === 'device:access').data.wan.routes[0].via.map((v) => v.name)).toEqual(['a', 'b']);
    expect(graph.beyond.edges).toEqual([]);
  });

  test('two sites with the same private gateway address stay apart', () => {
    const graph = map({
      devices: [
        device('sw1', { location: 'One' }), device('gw1', { location: 'One', ipAddress: '192.168.1.1' }),
        device('sw2', { location: 'Two' }), device('gw2', { location: 'Two', ipAddress: '192.168.1.1' }),
      ],
      states: [state('sw1', via('192.168.1.1')), state('sw2', via('192.168.1.1'))],
    });
    const holder = (id) => graph.nodes.find((n) => n.id === `device:${id}`).data.wan.routes[0].via.map((v) => v.name);
    expect([holder('sw1'), holder('sw2')]).toEqual([['gw1'], ['gw2']]);
  });

  test('many devices with one gateway: a line from those that route, else from the best connected', () => {
    const devices = ['a', 'b', 'c'].map((id) => device(id));
    const links = [link('b', '1', { remoteSysName: 'a' }), link('b', '2', { remoteSysName: 'c' })];
    const flat = map({ devices, links, states: devices.map((d) => state(d.id, via('10.0.0.1'))) });
    expect(lines(flat)).toEqual(['cloud:unknown > device:b (route)']);
    expect(flat.beyond.edges[0].usedBy.map((d) => d.name)).toEqual(['a', 'b', 'c']);

    const svis = [{ vlan: 1, ip: '10.1.0.1/24' }, { vlan: 2, ip: '10.2.0.1/24' }];
    const routed = map({ devices, links, states: devices.map((d) => state(d.id, via('10.0.0.1'), d.id === 'b' ? [] : svis)) });
    expect(lines(routed)).toEqual(['cloud:unknown > device:a (route)', 'cloud:unknown > device:c (route)']);
  });

  test('a default gateway NetHelper cannot read still has a way out; a switch in between does not get one', () => {
    const devices = [device('access', { managementMode: 'cloud', cloudStatus: 'online' })];
    const states = [state('access', via('10.0.0.1'))];
    const links = [link('access', '1', { remoteMac: 'aa:bb:cc:00:00:01', remoteSysName: 'fw', remoteMgmtIp: '10.0.0.1' })];
    expect(lines(map({ devices, states, links }))).toEqual(['cloud:internet > ghost:aa:bb:cc:00:00:01 (route)']);

    const gateway = device('gw', { type: 'gateway', ipAddress: '10.0.0.1' });
    expect(lines(map({ devices: [...devices, gateway], states }))).toEqual(['cloud:internet > device:gw (route)']);
    expect(lines(map({ devices: [...devices, { ...gateway, type: 'switch' }], states }))).toEqual([]);
  });

  test('a cloud drawn by hand replaces the worked-out line of its device', () => {
    const cloud = { id: 'c1', name: 'Comcast', kind: 'internet', links: [{ node: 'device:core', label: 'fiber' }, { node: 'device:gone' }] };
    const input = { devices: [device('core', { location: 'HQ' })], states: [state('core', via('10.0.0.1'))], clouds: [cloud] };
    const graph = map(input);
    expect(lines(graph)).toEqual(['cloud:c1 > device:core (manual)']);
    expect(graph.beyond.edges[0].name).toBe('fiber');
    expect(graph.beyond.nodes).toEqual([expect.objectContaining({ id: 'cloud:c1', data: expect.objectContaining({ name: 'Comcast', manual: true, cloudId: 'c1' }) })]);
  });

  test('a cloud whose devices are all gone shows on the full map only', () => {
    const clouds = [{ id: 'c1', name: 'MPLS', kind: 'mpls', links: [{ node: 'device:gone' }] }];
    const devices = [device('core', { location: 'HQ' })];
    expect(map({ devices, clouds }).beyond.nodes).toHaveLength(1);
    expect(map({ devices, clouds, site: 'HQ' }).beyond.nodes).toHaveLength(0);
  });

  test('clouds never join the graph other features walk', () => {
    const input = {
      devices: [device('a', { location: 'One' }), device('b', { location: 'Two' })],
      states: ['a', 'b'].map((id) => state(id, { uplinks: [{ name: 'wan', up: true }] })),
    };
    const graph = map(input);
    expect(graph.beyond.edges).toHaveLength(2);
    expect(graph.nodes.map((n) => n.kind)).toEqual(['device', 'device']);
    expect(graph.edges).toEqual([]);
    expect(graph.stats.links).toBe(0);
    expect(buildGraph({ links: [], ...input })).not.toHaveProperty('beyond');
  });

  test('a failed read keeps the last answer and says why', () => {
    const graph = map({ devices: [device('core')], states: [{ ...state('core', via('10.0.0.1')), wanError: 'timeout' }] });
    expect(graph.nodes[0].data.wan).toMatchObject({ error: 'timeout', routes: [expect.objectContaining({ nextHop: '10.0.0.1' })] });
  });
});
