/** The way out of the network: what is read (wan-snapshot, parsers) and what the map draws from it (beyond.js). */
const { makeWanSnapshot, isPublicIp } = require('../../src/services/topology/wan-snapshot');
const { parseCxDefaultRoutes } = require('../../src/services/topology/parsers/aos-cx-routes');
const { parseIosDefaultRoutes } = require('../../src/services/topology/parsers/ios-routes');
const { parseMistNeighbors } = require('../../src/services/topology/parsers/mist');
const { buildGraph } = require('../../src/services/topology/graph');
const cx = require('../fixtures/aos-cx-live/default-route.json');
const ios = (name) => require('fs').readFileSync(require('path').join(__dirname, '../fixtures/ios-live', `${name}.txt`), 'utf8');
const mistStats = require('../fixtures/mist-live/stats-devices-allfields-online.json');

describe('reading', () => {
  test('AOS-CX: next hop, VRF and interface, from a live reply', () => {
    expect(parseCxDefaultRoutes(cx.router)).toEqual([{ vrf: 'default', nextHop: '192.168.252.1', interface: 'vlan252' }]);
    expect(parseCxDefaultRoutes({})).toEqual([]);
  });

  test('Cisco IOS: the next hop, and its interface from the forwarding table, from live replies', () => {
    const live = { route: ios('show-ip-route-default'), cef: ios('show-ip-cef-default'), gateway: ios('show-ip-default-gateway') };
    const route = { vrf: 'default', nextHop: '10.0.0.1', interface: 'Vlan10' };
    expect(parseIosDefaultRoutes(live)).toEqual([route]);
    // Without CEF only the interface is missing.
    expect(parseIosDefaultRoutes({ ...live, cef: "% Invalid input detected at '^' marker." })).toEqual([{ ...route, interface: null }]);
  });

  test('Cisco IOS: a learned route with two next hops (from the command reference)', () => {
    const route = [
      'Routing entry for 0.0.0.0/0, supernet',
      '  Known via "ospf 1", distance 110, metric 1, candidate default path, type extern 2, forward metric 2',
      '  Last update from 10.1.0.1 on Vlan20, 00:01:10 ago',
      '  Routing Descriptor Blocks:',
      '    10.2.0.1, from 192.0.2.2, 00:01:10 ago, via GigabitEthernet1/0/1',
      '      Route metric is 1, traffic share count is 1',
      '  * 10.1.0.1, from 192.0.2.1, 00:01:10 ago, via Vlan20',
      '      Route metric is 1, traffic share count is 1',
    ].join('\r\n');
    expect(parseIosDefaultRoutes({ route }).map((r) => [r.nextHop, r.interface])).toEqual([
      ['10.2.0.1', 'GigabitEthernet1/0/1'], ['10.1.0.1', 'Vlan20'],
    ]);
  });

  test('Cisco IOS: a layer-2 switch\'s gateway, no way out at all, and a refused read', () => {
    const none = '% Network not in table';
    expect(parseIosDefaultRoutes({ route: none, gateway: '10.0.0.1\n' })).toEqual([{ vrf: 'default', nextHop: '10.0.0.1', interface: null }]);
    expect(parseIosDefaultRoutes({ route: none, gateway: '0.0.0.0' })).toEqual([]);
    expect(() => parseIosDefaultRoutes({ route: '% Invalid input detected', gateway: '' })).toThrow(/did not answer/);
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
    const through = (cloud, ip) => [`cloud:${cloud} > hop:|${ip} (route)`, `hop:|${ip} > device:core (hop)`];
    expect(at({})).toEqual(through('unknown', '192.168.252.1'));
    expect(at({ managementMode: 'cloud', cloudStatus: 'online' })).toEqual(through('internet', '192.168.252.1'));
    expect(at({ managementMode: 'cloud' })).toEqual(through('unknown', '192.168.252.1'));
    expect(at({}, { ...via('10.0.0.1'), publicIp: '203.0.113.9' })).toEqual(through('internet', '10.0.0.1'));
    // A public next hop is the provider's: no box of its own.
    expect(at({}, via('8.8.8.8'))).toEqual(['cloud:internet > device:core (route)']);
  });

  test('the gateway box says who uses it, on which interface, and its port only when one is known', () => {
    const input = { devices: [device('core'), device('other')], states: [state('core', { routes: [{ nextHop: '10.0.0.1', interface: 'vlan252' }] })] };
    const at = (...hopSightings) => map({ ...input, hopSightings });
    const seen = (deviceId, port, ip = '10.0.0.1') => ({ deviceId, port, ip });
    const graph = at(seen('core', '1/1/51'));
    expect(graph.beyond.nodes).toContainEqual({ id: 'hop:|10.0.0.1', kind: 'hop', data: { name: '10.0.0.1', usedBy: [{ id: 'device:core', name: 'core' }] } });
    const port = (g) => g.beyond.edges.find((e) => e.how === 'hop').port;
    expect(graph.beyond.edges).toContainEqual(expect.objectContaining({ how: 'hop', interface: 'vlan252', port: '1/1/51' }));
    expect(port(at())).toBeNull();
    expect(port(at(seen('core', '1/1/51'), seen('core', '1/1/52')))).toBeNull();
    expect(port(at(seen('other', '1/1/9'), seen('core', '1/1/9', '10.0.0.2')))).toBeNull();
    expect(graph.nodes).toHaveLength(2);
    expect(graph.stats).toMatchObject({ devices: 2, ghosts: 0, links: 0 });
  });

  test('a next hop on the map is named, by routed interface too, and draws nothing where links join the two', () => {
    const graph = map({
      links: [link('access', '1', { remoteSysName: 'core' })],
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

  test('the same address in an unrelated network is not this device\'s gateway', () => {
    const devices = [device('core', { location: 'HQ' }), device('far', { location: 'Elsewhere' })];
    const fw = link('far', '1', { remoteMac: 'aa:bb:cc:00:00:01', remoteSysName: 'fw', remoteMgmtIp: '10.0.0.1' });
    const states = [state('core', via('10.0.0.1'))];
    const holders = (links, site) => map({ devices, states, links, site }).nodes.find((n) => n.id === 'device:core').data.wan.routes[0].via.map((v) => v.name);
    expect(holders([fw])).toEqual([]);
    expect(lines(map({ devices, states, links: [fw] }))).toEqual(['cloud:unknown > hop:HQ|10.0.0.1 (route)', 'hop:HQ|10.0.0.1 > device:core (hop)']);
    // Joined by links, however many: the same network.
    expect(holders([fw, link('far', '2', { remoteSysName: 'core' })])).toEqual(['fw']);
    // Inventory devices too.
    const gw = device('gw', { location: 'Elsewhere', ipAddress: '10.0.0.1' });
    const both = (links) => map({ devices: [...devices, gw], states, links }).nodes.find((n) => n.id === 'device:core').data.wan.routes[0].via;
    expect(both([])).toEqual([]);
    expect(both([link('gw', '1', { remoteSysName: 'core' })])).toEqual([{ id: 'device:gw', name: 'gw' }]);
  });

  test('many devices with one gateway: a line from those that route, else from the best connected', () => {
    const devices = ['a', 'b', 'c'].map((id) => device(id));
    const links = [link('b', '1', { remoteSysName: 'a' }), link('b', '2', { remoteSysName: 'c' })];
    const flat = map({ devices, links, states: devices.map((d) => state(d.id, via('10.0.0.1'))) });
    expect(lines(flat)).toEqual(['cloud:unknown > hop:|10.0.0.1 (route)', 'hop:|10.0.0.1 > device:b (hop)']);
    expect(flat.beyond.edges[0].usedBy.map((d) => d.name)).toEqual(['a', 'b', 'c']);

    const svis = [{ vlan: 1, ip: '10.1.0.1/24' }, { vlan: 2, ip: '10.2.0.1/24' }];
    const routed = map({ devices, links, states: devices.map((d) => state(d.id, via('10.0.0.1'), d.id === 'b' ? [] : svis)) });
    expect(lines(routed)).toEqual([
      'cloud:unknown > hop:|10.0.0.1 (route)', 'hop:|10.0.0.1 > device:a (hop)', 'hop:|10.0.0.1 > device:c (hop)',
    ]);
  });

  test('a default gateway NetHelper cannot read still has a way out; a switch in between does not get one', () => {
    const devices = [device('access', { managementMode: 'cloud', cloudStatus: 'online' })];
    const states = [state('access', via('10.0.0.1'))];
    const links = [link('access', '1', { remoteMac: 'aa:bb:cc:00:00:01', remoteSysName: 'fw', remoteMgmtIp: '10.0.0.1' })];
    expect(lines(map({ devices, states, links }))).toEqual(['cloud:internet > ghost:aa:bb:cc:00:00:01 (route)']);

    const gateway = device('gw', { type: 'gateway', ipAddress: '10.0.0.1' });
    const cabled = [link('access', '1', { remoteSysName: 'gw' })];
    expect(lines(map({ devices: [...devices, gateway], states, links: cabled }))).toEqual(['cloud:internet > device:gw (route)']);
    expect(lines(map({ devices: [...devices, { ...gateway, type: 'switch' }], states, links: cabled }))).toEqual([]);
    // A firewall in the inventory that sends no LLDP still connects to what routes to it.
    expect(lines(map({ devices: [...devices, gateway], states }))).toEqual(['cloud:internet > device:gw (route)', 'device:gw > device:access (hop)']);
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
