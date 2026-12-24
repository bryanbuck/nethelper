/**
 * topology.service: transport dispatch and persistence, with every transport
 * and the database mocked.
 */
const crypto = require('crypto');

function createStore() {
  const links = [];
  const states = new Map();
  const changes = [];
  const prisma = {
    links,
    states,
    changes,
    deviceTopologyState: {
      async findUnique({ where }) { return states.get(where.deviceId) || null; },
      upsert({ where, create, update }) {
        return { run: () => states.set(where.deviceId, { ...(states.get(where.deviceId) || create), ...update }) };
      },
    },
    deviceLink: {
      async findMany({ where }) { return links.filter((l) => l.deviceId === where.deviceId).map((l) => ({ ...l })); },
      create({ data }) { return { run: () => links.push({ id: crypto.randomUUID(), ...data }) }; },
      update({ where, data }) { return { run: () => Object.assign(links.find((l) => l.id === where.id), data) }; },
    },
    topologyChange: {
      createMany({ data }) { return { run: () => changes.push(...data) }; },
    },
    async $transaction(ops) { for (const op of ops) op.run(); },
  };
  // upsert outside a transaction (failure path) must apply immediately
  const upsert = prisma.deviceTopologyState.upsert;
  prisma.deviceTopologyState.upsert = (args) => {
    const op = upsert(args);
    const promise = Promise.resolve().then(() => op.run());
    promise.run = op.run;
    return promise;
  };
  return prisma;
}

let mockStore;
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockStore }));
jest.mock('../../src/services/settings.service', () => ({ getDeviceCredentialsForUse: jest.fn() }));
jest.mock('../../src/services/device-poller.service', () => ({ withCxSession: jest.fn() }));
jest.mock('../../src/services/ssh-device.service', () => ({ getNeighbors: jest.fn() }));
jest.mock('../../src/services/cloud-providers/cloud-provider-factory', () => ({ forDevice: jest.fn() }));
jest.mock('../../src/services/device-api/junos-api', () => {
  const getLldpTopology = jest.fn();
  const JunosAPI = jest.fn(() => ({ getLldpTopology }));
  JunosAPI.getLldpTopology = getLldpTopology;
  return JunosAPI;
});

const settingsService = require('../../src/services/settings.service');
const devicePoller = require('../../src/services/device-poller.service');
const sshDevice = require('../../src/services/ssh-device.service');
const CloudProviderFactory = require('../../src/services/cloud-providers/cloud-provider-factory');
const BaseCloudProvider = require('../../src/services/cloud-providers/base-cloud-provider');
const JunosAPI = require('../../src/services/device-api/junos-api');
const topology = require('../../src/services/topology/topology.service');
const { makeVlanSnapshot } = require('../../src/services/topology/vlan-membership');
const { makeVxlanSnapshot } = require('../../src/services/topology/vxlan-membership');

const cx = {
  id: 'd-cx', name: 'Sw-Access1', type: 'switch', vendor: 'aruba', platform: 'aos-cx', ipAddress: '10.0.0.14', managementMode: 'cloud',
};
const neighbor = (localPort, chassisId, portId, sysName) => ({
  localPort, chassisId, portId, sysName, mac: chassisId, capabilities: ['bridge'], protocol: 'lldp',
});

function stubCx(neighbors, extra = {}) {
  devicePoller.withCxSession.mockImplementation(async (_device, _creds, fn) => fn({
    getLldpNeighbors: async () => neighbors,
    getLldpIdentity: async () => ({ chassisId: 'ec:67:94:00:20:00', sysName: 'Sw-Access1' }),
    getVlanMembership: async () => null,
    getVxlanState: async () => null,
    getDefaultRoutes: async () => [],
    ...extra,
  }));
}

beforeEach(() => {
  mockStore = createStore();
  jest.clearAllMocks();
  settingsService.getDeviceCredentialsForUse.mockResolvedValue({ username: 'u', password: 'p' });
});

test('a platform without a neighbor source is unsupported, and nothing is contacted', async () => {
  const result = await topology.collectDevice({ id: 'd-x', name: 'mystery', type: 'access_point', vendor: 'other' });
  expect(result.status).toBe('unsupported');
  expect(mockStore.states.get('d-x')).toMatchObject({ status: 'unsupported' });
  expect(settingsService.getDeviceCredentialsForUse).not.toHaveBeenCalled();
});

test('AOS-CX without a credential is skipped with a reason the user can act on', async () => {
  settingsService.getDeviceCredentialsForUse.mockResolvedValue(null);
  CloudProviderFactory.forDevice.mockResolvedValue(new BaseCloudProvider({ provider: 'aruba_central', name: 'Central', baseUrl: 'https://x', credentials: {} }));
  const result = await topology.collectDevice(cx);
  expect(result.status).toBe('skipped');
  expect(result.reason).toMatch(/linked credential/);
  expect(devicePoller.withCxSession).not.toHaveBeenCalled();
});

test('a Central-managed CX switch is read over local REST; first run records links, not changes', async () => {
  stubCx([neighbor('1/1/13', '14:ab:ec:00:10:00', '1/1/6', 'Sw-CoreB'), neighbor('1/1/4', '04:2a:e2:00:30:4e', 'P1', 'phone')]);
  const result = await topology.collectDevice(cx);
  expect(result).toMatchObject({ status: 'ok', source: 'AOS-CX REST', neighbors: 2, changes: 0 });
  expect(mockStore.links).toHaveLength(2);
  expect(mockStore.states.get('d-cx')).toMatchObject({ status: 'ok', chassisId: 'ec:67:94:00:20:00', neighborCount: 2 });
  expect(mockStore.changes).toEqual([]);
  expect(CloudProviderFactory.forDevice).not.toHaveBeenCalled();
});

test('the next run records what changed', async () => {
  stubCx([neighbor('1/1/13', '14:ab:ec:00:10:00', '1/1/6', 'Sw-CoreB'), neighbor('1/1/4', '04:2a:e2:00:30:4e', 'P1', 'phone')]);
  await topology.collectDevice(cx);
  stubCx([neighbor('1/1/13', '14:ab:ec:00:10:00', '1/1/6', 'Sw-CoreB')]);
  const result = await topology.collectDevice(cx);
  expect(result.changes).toBe(1);
  expect(mockStore.changes[0]).toMatchObject({ deviceId: 'd-cx', type: 'link.removed', localPort: '1/1/4' });
  expect(mockStore.links.find((l) => l.localPort === '1/1/4').active).toBe(false);
});

test('a failed read leaves existing links alone', async () => {
  stubCx([neighbor('1/1/13', '14:ab:ec:00:10:00', '1/1/6', 'Sw-CoreB')]);
  await topology.collectDevice(cx);
  devicePoller.withCxSession.mockRejectedValue(new Error('connect ETIMEDOUT'));
  const result = await topology.collectDevice(cx);
  expect(result).toMatchObject({ status: 'failed', reason: 'connect ETIMEDOUT' });
  expect(mockStore.links.every((l) => l.active)).toBe(true);
  expect(mockStore.states.get('d-cx')).toMatchObject({ status: 'failed', chassisId: 'ec:67:94:00:20:00' });
});

test('a cloud AP whose provider has no neighbor API is unsupported', async () => {
  CloudProviderFactory.forDevice.mockResolvedValue(new BaseCloudProvider({ provider: 'juniper_mist', name: 'Mist', baseUrl: 'https://x', credentials: {} }));
  const result = await topology.collectDevice({
    id: 'd-ap', name: 'ap1', type: 'access_point', vendor: 'juniper', managementMode: 'cloud',
  });
  expect(result.status).toBe('unsupported');
  expect(result.reason).toMatch(/does not support "topology"/);
});

test('a Mist-managed EX with an IP and a credential is read over NETCONF, not the cloud', async () => {
  settingsService.getDeviceCredentialsForUse.mockResolvedValue({ username: 'u', password: 'p' });
  JunosAPI.getLldpTopology.mockResolvedValue({
    neighbors: [neighbor('mge-0/0/0', 'a8:f7:d9:00:60:0b', 'eth0', 'JNAP-01')],
    identity: { chassisId: '4c:4a:b4:00:40:80', sysName: 'JNEX-01' },
  });
  const vlans = makeVlanSnapshot({ ports: [{ port: 'mge-0/0/0', mode: 'access', untagged: 1 }] });
  const listNeighbors = jest.fn(async () => new Map([['SN-EX', { neighbors: [], vlans }]]));
  CloudProviderFactory.forDevice.mockResolvedValue({
    integration: { id: 'mist-1' }, label: 'Juniper Mist', supports: () => true, listNeighbors,
  });
  const result = await topology.collectDevice({
    id: 'd-ex', name: 'JNEX-01', serial: 'SN-EX', type: 'switch', vendor: 'juniper', platform: 'junos', ipAddress: '172.16.10.102', managementMode: 'cloud',
  });
  // Links over NETCONF; the cloud is asked only for its port VLAN view.
  expect(result).toMatchObject({ status: 'ok', source: 'Junos NETCONF', neighbors: 1 });
  expect(sshDevice.getNeighbors).not.toHaveBeenCalled();
  expect(mockStore.states.get('d-ex')).toMatchObject({ vlans, vlanSource: 'Juniper Mist', vlanError: null });
});

test('AOS-CX VLANs are stored with the links; a failed VLAN read keeps the last ones', async () => {
  const vlans = makeVlanSnapshot({ vlans: [{ id: 10, name: 'users' }], ports: [{ port: '1/1/13', mode: 'trunk', untagged: 1, tagged: [10] }] });
  stubCx([neighbor('1/1/13', '14:ab:ec:00:10:00', '1/1/6', 'Sw-CoreB')], { getVlanMembership: async () => vlans });
  await topology.collectDevice(cx);
  expect(mockStore.states.get('d-cx')).toMatchObject({ vlans, vlanSource: 'AOS-CX REST', vlanError: null });

  stubCx([neighbor('1/1/13', '14:ab:ec:00:10:00', '1/1/6', 'Sw-CoreB')], {
    getVlanMembership: async () => { throw new Error('HTTP 403'); },
  });
  const result = await topology.collectDevice(cx);
  expect(result.status).toBe('ok');
  expect(mockStore.states.get('d-cx')).toMatchObject({ vlans, vlanSource: 'AOS-CX REST', vlanError: 'HTTP 403' });
});

test('AOS-CX VXLAN state is stored with the links; a failed read keeps the last; no VXLAN clears it', async () => {
  const vxlan = makeVxlanSnapshot({
    vteps: [{ iface: 'vxlan1', sourceIp: '10.15.20.20' }],
    vnis: [{ vni: 110, vlan: 110, state: 'operational' }],
    peers: [{ iface: 'vxlan1', remoteIp: '10.15.20.25', vnis: [110], state: 'operational' }],
  });
  const links = [neighbor('1/1/13', '14:ab:ec:00:10:00', '1/1/6', 'Sw-CoreB')];
  stubCx(links, { getVxlanState: async () => vxlan });
  await topology.collectDevice(cx);
  expect(mockStore.states.get('d-cx')).toMatchObject({ vxlan, vxlanSource: 'AOS-CX REST', vxlanError: null });

  stubCx(links, { getVxlanState: async () => { throw new Error('HTTP 404'); } });
  expect((await topology.collectDevice(cx)).status).toBe('ok');
  expect(mockStore.states.get('d-cx')).toMatchObject({ vxlan, vxlanError: 'HTTP 404' });

  stubCx(links);
  await topology.collectDevice(cx);
  expect(mockStore.states.get('d-cx')).toMatchObject({ vxlanSource: null, vxlanCollectedAt: null, vxlanError: null });
});

test('a switch read through Central gets its VLANs from the per-switch read; a failure keeps the links', async () => {
  const vlans = makeVlanSnapshot({ ports: [{ port: '2', mode: 'access', untagged: 110 }] });
  const getSwitchVlans = jest.fn(async () => vlans);
  // Central's topology entries carry no `vlans` key.
  const listNeighbors = jest.fn(async () => new Map([['SN-S', {
    neighbors: [neighbor('2', '5c:5b:35:00:00:0c', '1/1/1', 'Lab-Edge0')], identity: {}, online: true,
  }]]));
  CloudProviderFactory.forDevice.mockResolvedValue({
    integration: { id: 'central-1' }, label: 'Buck Lab', supports: () => true, listNeighbors, getSwitchVlans,
  });
  const core = {
    id: 'd-core', name: 'Lab-Core', serial: 'SN-S', type: 'switch', vendor: 'aruba', platform: 'aos-s', managementMode: 'cloud',
  };
  const result = await topology.collectDevice(core);
  expect(result).toMatchObject({ status: 'ok', source: 'Buck Lab', neighbors: 1 });
  expect(getSwitchVlans).toHaveBeenCalledWith('SN-S');
  expect(mockStore.states.get('d-core')).toMatchObject({ vlans, vlanSource: 'Buck Lab', vlanError: null });

  getSwitchVlans.mockRejectedValueOnce(new Error('Rate limit exceeded'));
  expect((await topology.collectDevice(core)).status).toBe('ok');
  expect(mockStore.states.get('d-core')).toMatchObject({ vlans, vlanError: 'Rate limit exceeded' });
});

test('a cloud AP is never asked for switch VLANs', async () => {
  const getSwitchVlans = jest.fn();
  CloudProviderFactory.forDevice.mockResolvedValue({
    integration: { id: 'central-1' },
    label: 'Buck Lab',
    supports: () => true,
    getSwitchVlans,
    listNeighbors: async () => new Map([['SN-AP', { neighbors: [], identity: {}, online: true }]]),
  });
  await topology.collectDevice({
    id: 'd-ap2', name: 'ap', serial: 'SN-AP', type: 'access_point', vendor: 'aruba', managementMode: 'cloud',
  });
  expect(getSwitchVlans).not.toHaveBeenCalled();
  expect(mockStore.states.get('d-ap2')).toMatchObject({ status: 'ok', vlanSource: null });
});

test('AOS-S reads over SSH', async () => {
  sshDevice.getNeighbors.mockResolvedValue({ neighbors: [neighbor('1', '00:1a:1e:00:00:00', '24', 'sw-core')], identity: {} });
  const result = await topology.collectDevice({
    id: 'd-s', name: 'sw-access', type: 'switch', vendor: 'aruba', platform: 'aos-s', ipAddress: '10.0.0.5',
  });
  expect(result).toMatchObject({ status: 'ok', source: 'SSH', neighbors: 1 });
  // AOS-S has no CLI VLAN read: nothing stored, nothing stale kept.
  expect(mockStore.states.get('d-s')).toMatchObject({ vlanSource: null, vlanError: null });
});

test('IOS VLANs read over SSH are stored with the links; a failed VLAN read keeps the last ones', async () => {
  const vlans = makeVlanSnapshot({ vlans: [{ id: 10, name: 'users' }], ports: [{ port: 'Te0/1', mode: 'trunk', untagged: 1, tagged: [10] }] });
  const ios = {
    id: 'd-ios', name: 'sw-ios', type: 'switch', vendor: 'cisco', platform: 'ios-xe', ipAddress: '10.0.0.9',
  };
  sshDevice.getNeighbors.mockResolvedValue({ neighbors: [neighbor('Te0/1', '00:1a:1e:00:00:00', '1/1/25', 'sw-core')], identity: {}, vlans });
  await topology.collectDevice(ios);
  expect(mockStore.states.get('d-ios')).toMatchObject({ vlans, vlanSource: 'SSH', vlanError: null });

  sshDevice.getNeighbors.mockResolvedValue({
    neighbors: [neighbor('Te0/1', '00:1a:1e:00:00:00', '1/1/25', 'sw-core')], identity: {}, vlans: null, vlanError: 'show interfaces status did not answer',
  });
  const result = await topology.collectDevice(ios);
  expect(result).toMatchObject({ status: 'ok', neighbors: 1 });
  expect(mockStore.states.get('d-ios')).toMatchObject({ vlans, vlanError: 'show interfaces status did not answer' });

  const wan = { uplinks: [], routes: [{ vrf: 'default', nextHop: '10.0.0.1', interface: 'Vlan10' }], publicIp: null };
  sshDevice.getNeighbors.mockResolvedValue({ neighbors: [], identity: {}, vlans, wan });
  await topology.collectDevice(ios);
  expect(mockStore.states.get('d-ios')).toMatchObject({ wan, wanSource: 'SSH', wanError: null });
});

test('the default route is stored with the links; a failed read keeps the last one, none clears it', async () => {
  const route = [{ vrf: 'default', nextHop: '192.168.252.1', interface: 'vlan252' }];
  stubCx([], { getDefaultRoutes: async () => route });
  await topology.collectDevice(cx);
  const stored = { wan: { uplinks: [], publicIp: null, routes: [route[0]] }, wanSource: 'AOS-CX REST' };
  expect(mockStore.states.get('d-cx')).toMatchObject({ ...stored, wanError: null });

  stubCx([], { getDefaultRoutes: async () => { throw new Error('timeout'); } });
  expect((await topology.collectDevice(cx)).status).toBe('ok');
  expect(mockStore.states.get('d-cx')).toMatchObject({ ...stored, wanError: 'timeout' });

  stubCx([]);
  await topology.collectDevice(cx);
  expect(mockStore.states.get('d-cx')).toMatchObject({ wanSource: null, wanError: null });
});

test('a gateway keeps its WAN uplinks while its cloud reports it offline', async () => {
  const wan = { uplinks: [{ name: 'wan0', kind: 'internet', up: true }], routes: [], publicIp: null };
  const entry = { neighbors: [], identity: {}, online: true, wan };
  CloudProviderFactory.forDevice.mockResolvedValue({
    integration: { id: 'central-1' }, label: 'Central', supports: () => true, listNeighbors: async () => new Map([['SN-GW', entry]]),
  });
  const gw = { id: 'd-gw', name: 'gw', serial: 'SN-GW', type: 'gateway', vendor: 'aruba', managementMode: 'cloud' };
  await topology.collectDevice(gw);
  entry.online = false;
  entry.wan = null;
  expect((await topology.collectDevice(gw)).status).toBe('skipped');
  expect(mockStore.states.get('d-gw')).toMatchObject({ wan, wanSource: 'Central' });
});

test('saveCloud trims, keeps one line per node, and creates or replaces', async () => {
  mockStore.mapCloud = { create: jest.fn(async (a) => a.data), update: jest.fn(async (a) => a) };
  const body = { name: ' Comcast ', kind: 'internet', links: [{ node: 'device:a', label: ' fiber ' }, { node: 'device:a', label: '' }] };
  expect(await topology.saveCloud(null, body, 'u1')).toEqual({ name: 'Comcast', kind: 'internet', links: [{ node: 'device:a', label: null }], updatedBy: 'u1' });
  expect((await topology.saveCloud('c1', body, 'u1')).where).toEqual({ id: 'c1' });
});

test('saveLayout keeps only finite positions', async () => {
  mockStore.mapLayout = { upsert: jest.fn(async (args) => args.create) };
  const saved = await topology.saveLayout('all', {
    'device:a': { x: 10.4, y: 20.6 }, 'device:b': { x: 'NaN', y: 1 }, 'device:c': null,
  }, 'u1');
  expect(saved.positions).toEqual({ 'device:a': { x: 10, y: 21 } });
  expect(topology.validScope('site:HQ')).toBe(true);
  expect(topology.validScope('bogus')).toBe(false);
});

test('getGraph reads the VLAN edge, STP and clouds by default and skips them with linksOnly', async () => {
  mockStore.mapCloud = { findMany: jest.fn(async () => []) };
  mockStore.device = { findMany: jest.fn(async () => []) };
  mockStore.deviceLink.findMany = jest.fn(async () => []);
  mockStore.deviceTopologyState.findMany = jest.fn(async () => []);
  const discovered = jest.spyOn(topology, 'loadDiscovered').mockResolvedValue([]);
  const edge = jest.spyOn(topology, 'loadVlanEdge').mockResolvedValue({});
  const stp = jest.spyOn(topology, 'loadStp').mockResolvedValue(null);
  try {
    await topology.getGraph();
    expect(edge).toHaveBeenCalledTimes(1);
    expect(stp).toHaveBeenCalledTimes(1);
    await topology.getGraph({ linksOnly: true });
    expect(edge).toHaveBeenCalledTimes(1);
    expect(stp).toHaveBeenCalledTimes(1);
    expect(mockStore.mapCloud.findMany).toHaveBeenCalledTimes(1);
  } finally {
    discovered.mockRestore();
    edge.mockRestore();
    stp.mockRestore();
  }
});

test('getGraph puts the status a deciding service check gave on the device node', async () => {
  const rows = [
    { id: 'd-sw', name: 'sw', type: 'switch', vendor: 'aruba', platform: 'aos-cx', managementMode: 'direct', pingStatus: 'online' },
    {
      id: 'd-cam', name: 'cam', type: 'endpoint', vendor: 'other', managementMode: 'direct', macAddress: '00:00:5e:00:53:01',
      pingStatus: 'online', cloudStatus: 'offline', checkStatus: 'offline',
    },
  ];
  // Answers like Prisma: only the selected columns.
  const pick = (row, select) => Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, row[k]]));
  mockStore.device = { findMany: jest.fn(async ({ select }) => rows.map((row) => pick(row, select))) };
  // A watched device is on the map only as a switch's LLDP/CDP neighbor.
  mockStore.deviceLink.findMany = jest.fn(async () => [{
    deviceId: 'd-sw', localPort: '1/1/4', remoteChassisId: '00:00:5e:00:53:01', remoteMac: '00:00:5e:00:53:01',
    remotePortId: 'eth0', remoteCapabilities: ['station'], source: 'lldp',
  }]);
  mockStore.deviceTopologyState.findMany = jest.fn(async () => []);
  const discovered = jest.spyOn(topology, 'loadDiscovered').mockResolvedValue([]);
  try {
    const graph = await topology.getGraph({ linksOnly: true });
    const node = graph.nodes.find((n) => n.id === 'device:d-cam');
    expect(node.data).toMatchObject({ pingStatus: 'online', checkStatus: 'offline' });
  } finally {
    discovered.mockRestore();
  }
});
