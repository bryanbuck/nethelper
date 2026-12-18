/**
 * The AI tool registry (services/ai/tools): who sees which tool, argument
 * checking, the audit trail, and device scope inside the tools. Prisma and
 * the services the tools read are mocked.
 */
const mockPrisma = {
  device: { findMany: jest.fn(), count: jest.fn() },
  alert: { findMany: jest.fn(), count: jest.fn(), groupBy: jest.fn() },
  configBackup: { findFirst: jest.fn() },
  auditLog: { create: jest.fn(async ({ data }) => data) },
  portClient: { findMany: jest.fn() },
  deviceLink: { findMany: jest.fn() },
  discoveryScan: { findFirst: jest.fn() },
  discoveredDevice: { findFirst: jest.fn() },
  serviceCheck: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/topology/topology.service', () => ({ getDeviceNeighbors: jest.fn(), getGraph: jest.fn() }));
jest.mock('../../src/services/ports/port-view.service', () => {
  class PortError extends Error {}
  return {
    search: jest.fn(), getPorts: jest.fn(), getPort: jest.fn(), PortError,
  };
});
jest.mock('../../src/services/watched-device.service', () => ({ watchedByMac: jest.fn(async () => new Map()) }));
jest.mock('../../src/services/activity.service', () => {
  class ActivityError extends Error {}
  return { list: jest.fn(), ActivityError };
});
jest.mock('../../src/services/device-history.service', () => ({ getHistory: jest.fn() }));
jest.mock('../../src/services/config-backup.service', () => ({ getBackupContent: jest.fn() }));

const tools = require('../../src/services/ai/tools');
const { validateArgs } = require('../../src/services/ai/tools/schema');
const topologyService = require('../../src/services/topology/topology.service');
const portView = require('../../src/services/ports/port-view.service');
const configBackupService = require('../../src/services/config-backup.service');
const activityService = require('../../src/services/activity.service');
const historyService = require('../../src/services/device-history.service');
const watchedDevices = require('../../src/services/watched-device.service');
const { blastRadius } = require('../../src/services/ai/tools/blast-radius');

const ALL = ['inventory', 'network', 'identity', 'config'];
const user = { id: 'u1', role: 'admin' };
const access = (role, dataClasses = ALL, deviceScope = null) => ({ role, dataClasses, deviceScope });
const call = (name, args, acc = access('admin')) => tools.callTool(name, args, { user, access: acc, via: 'mcp', tokenId: 't1' });

const SW1 = { id: '11111111-1111-4111-8111-111111111111', name: 'core-1', type: 'switch', vendor: 'aruba', platform: 'aos-cx', pingStatus: 'online', managementMode: 'direct', ipAddress: '10.0.0.1', deviceGroups: [] };
const SW2 = { id: '22222222-2222-4222-8222-222222222222', name: 'edge-2', type: 'switch', vendor: 'cisco', platform: 'ios-xe', pingStatus: 'offline', managementMode: 'direct', deviceGroups: [] };

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.device.findMany.mockResolvedValue([]);
  mockPrisma.portClient.findMany.mockResolvedValue([]);
  mockPrisma.deviceLink.findMany.mockResolvedValue([]);
  watchedDevices.watchedByMac.mockResolvedValue(new Map());
});

describe('which tools a caller sees', () => {
  test('every tool is filtered by data class and role', () => {
    const names = (acc) => tools.visibleTools(acc).map((t) => t.name).sort();
    expect(names(access('admin'))).toEqual(['activity', 'blast_radius', 'config_diff', 'device_history', 'device_neighbors',
      'find_devices', 'fleet_summary', 'get_device', 'list_alerts', 'list_checks', 'port_details', 'where_is', 'who_has_address']);
    expect(names(access('admin', ['inventory']))).toEqual(['activity', 'device_history', 'find_devices', 'fleet_summary', 'get_device', 'list_alerts', 'list_checks']);
    expect(names(access('viewer'))).not.toContain('config_diff');
    expect(names(access('operator', ['config']))).toEqual(['config_diff']);
    expect(names(access('admin', []))).toEqual([]);
  });

  test('a listed tool carries a description and an object schema', () => {
    for (const tool of tools.visibleTools(access('admin'))) {
      expect(tool.description.length).toBeGreaterThan(40);
      expect(tool.inputSchema.type).toBe('object');
      expect(ALL).toContain(tool.dataClass);
    }
  });

  test('a hidden tool is refused exactly like a missing one, and both are audited', async () => {
    const hidden = await call('config_diff', { device: 'core-1' }, access('viewer')).catch((e) => e);
    const missing = await call('no_such_tool', {}, access('viewer')).catch((e) => e);
    expect(hidden.code).toBe('UNKNOWN_TOOL');
    expect(missing.code).toBe('UNKNOWN_TOOL');
    expect(hidden.message).toBe('No tool named config_diff');
    expect(mockPrisma.auditLog.create).toHaveBeenCalledTimes(2);
    expect(mockPrisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'ai.tool-call', entity: 'AiTool', entityId: 'config_diff', userId: 'u1',
      changes: { via: 'mcp', tokenId: 't1', ok: false, error: 'UNKNOWN_TOOL' },
    });
  });
});

describe('arguments', () => {
  const schema = {
    type: 'object',
    properties: {
      q: { type: 'string', maxLength: 5, description: 'q' },
      n: { type: 'integer', minimum: 1, maximum: 10, default: 3, description: 'n' },
      kind: { type: 'string', enum: ['a', 'b'], description: 'kind' },
    },
    required: ['q'],
  };
  test('defaults, numeric strings and trimming', () => {
    expect(validateArgs(schema, { q: ' ab ' })).toEqual({ value: { q: 'ab', n: 3 }, errors: [] });
    expect(validateArgs(schema, { q: 'x', n: '7' }).value.n).toBe(7);
  });
  test('unknown, missing and out-of-range arguments are refused', () => {
    expect(validateArgs(schema, { q: 'toolong', n: 11, kind: 'c', extra: 1 }).errors).toEqual([
      'Unknown argument extra', 'q is at most 5 characters', 'n is at most 10', 'kind is one of: a, b',
    ]);
    expect(validateArgs(schema, {}).errors).toEqual(['q is required']);
  });
  test('a tool call with bad arguments says why', async () => {
    const error = await call('find_devices', { limit: 1000 }).catch((e) => e);
    expect(error.code).toBe('INVALID_ARGUMENTS');
    expect(error.message).toBe('limit is at most 100');
  });
});

describe('device scope', () => {
  const scoped = access('admin', ALL, { groupIds: ['g1'] });

  test('a group scope narrows every device query', async () => {
    mockPrisma.device.findMany
      .mockResolvedValueOnce([{ id: SW1.id }]) // resolveScope
      .mockResolvedValueOnce([SW1]);
    mockPrisma.device.count.mockResolvedValue(1);
    const result = await call('find_devices', { query: 'core' }, scoped);
    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({ deviceGroups: { some: { id: { in: ['g1'] } } } });
    expect(mockPrisma.device.findMany.mock.calls[1][0].where.AND[0]).toEqual({ id: { in: [SW1.id] } });
    expect(result.devices[0]).toMatchObject({ id: SW1.id, name: 'core-1', status: 'online', ip: '10.0.0.1' });
  });

  test('a device outside the scope is not found', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: SW1.id }]).mockResolvedValueOnce([]);
    const error = await call('get_device', { device: 'edge-2' }, scoped).catch((e) => e);
    expect(error.code).toBe('NOT_FOUND');
    expect(mockPrisma.device.findMany.mock.calls[1][0].where.AND[0]).toEqual({ id: { in: [SW1.id] } });
  });

  test('two devices with one name ask for an id', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([SW1, { ...SW2, name: 'core-1' }]);
    const error = await call('get_device', { device: 'core-1' }).catch((e) => e);
    expect(error.code).toBe('AMBIGUOUS');
    expect(error.message).toContain(SW2.id);
  });

  test('where_is drops sightings on switches outside the scope', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: SW1.id }]);
    portView.search.mockResolvedValue({
      clients: [
        { device: { id: SW1.id, name: 'core-1' }, port: '1/1/1', mac: 'aa:bb:cc:00:00:01', state: 'present' },
        { device: { id: SW2.id, name: 'edge-2' }, port: 'Gi0/1', mac: 'aa:bb:cc:00:00:02', state: 'present' },
      ],
      notes: [{ device: { id: SW2.id, name: 'edge-2' }, port: 'Gi0/1', label: 'printer' }],
    });
    const result = await call('where_is', { query: 'aa:bb' }, scoped);
    expect(result.clients.map((c) => c.switch.name)).toEqual(['core-1']);
    expect(result.portNotes).toEqual([]);
  });

  test('where_is masks a watched device outside the scope', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: SW1.id }, { id: 'w-in' }]);
    portView.search.mockResolvedValue({
      clients: [
        { device: { id: SW1.id, name: 'core-1' }, port: '1/1/1', mac: 'aa:bb:cc:00:00:01', state: 'present', watched: { id: 'w-in', name: 'lab-nas', status: 'online' } },
        { device: { id: SW1.id, name: 'core-1' }, port: '1/1/2', mac: 'aa:bb:cc:00:00:02', state: 'present', watched: { id: 'w-out', name: 'hr-db-01', status: 'online' } },
      ],
      notes: [],
    });
    const result = await call('where_is', { query: 'aa:bb' }, scoped);
    expect(result.clients.map((c) => c.watchedDevice)).toEqual([{ id: 'w-in', name: 'lab-nas', status: 'online' }, { outsideScope: true }]);
  });

  test('a neighbor outside the scope is only what it announced', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: SW1.id }]).mockResolvedValueOnce([SW1]);
    topologyService.getDeviceNeighbors.mockResolvedValue({
      state: { status: 'ok', collectedAt: new Date(0) },
      links: [
        { localPort: '1/1/49', remoteSysName: 'edge-2', remotePortId: 'Gi0/1', active: true, source: 'lldp', remoteDevice: { id: SW2.id, name: 'edge-2', type: 'switch' } },
        { localPort: '1/1/50', remoteSysName: 'old', remotePortId: 'x', active: false, source: 'lldp', remoteDevice: null },
      ],
    });
    const result = await call('device_neighbors', { device: 'core-1' }, scoped);
    expect(result.neighbors).toHaveLength(1);
    expect(result.neighbors[0]).toMatchObject({ remoteName: 'edge-2', device: null });
  });
});

describe('config_diff', () => {
  const OLD = 'hostname core-1\nsnmp-server community OldSecret123 ro\nvlan 10\n';
  const NEW = 'hostname core-1\nsnmp-server community NewSecret456 ro\nvlan 10\nvlan 20\n';

  beforeEach(() => {
    mockPrisma.device.findMany.mockResolvedValue([{ ...SW1, platform: 'ios-xe' }]);
    mockPrisma.configBackup.findFirst
      .mockResolvedValueOnce({ id: 'b2', createdAt: new Date('2026-12-10T10:00:00Z') })
      .mockResolvedValueOnce({ id: 'b1', createdAt: new Date('2026-12-09T10:00:00Z') });
  });

  test('diffs the newest change against the backup before it, secrets removed', async () => {
    configBackupService.getBackupContent.mockImplementation(async (id) => ({
      content: id === 'b1' ? OLD : NEW, artifact: { kind: 'cli', format: 'cli-text' },
    }));
    const result = await call('config_diff', { device: 'core-1' }, access('operator'));
    expect(result).toMatchObject({ from: { id: 'b1' }, to: { id: 'b2' }, kind: 'cli', additions: 2, deletions: 1, secretsRemoved: 2 });
    expect(result.patch).toContain('+vlan 20');
    expect(result.patch).not.toMatch(/OldSecret123|NewSecret456/);
    expect(result.patch).toMatch(/\[REDACTED/);
  });

  test('a platform the scrubber has no rules for shares nothing', async () => {
    mockPrisma.device.findMany.mockResolvedValue([{ ...SW1, platform: 'mystery-os' }]);
    configBackupService.getBackupContent.mockResolvedValue({ content: OLD, artifact: { kind: 'cli', format: 'cli-text' } });
    const error = await call('config_diff', { device: 'core-1' }, access('operator')).catch((e) => e);
    expect(error.code).toBe('UNAVAILABLE');
    expect(error.message).not.toContain('OldSecret123');
  });
});

test('an unexpected failure is a generic error, audited', async () => {
  mockPrisma.device.findMany.mockRejectedValue(new Error('connection refused to db.internal:5432'));
  const error = await call('fleet_summary', {}).catch((e) => e);
  expect(error.code).toBe('FAILED');
  expect(error.message).not.toContain('db.internal');
  expect(mockPrisma.auditLog.create.mock.calls[0][0].data.changes).toMatchObject({ ok: false, error: 'FAILED', dataClass: 'inventory' });
});

describe('blast radius (pure)', () => {
  const dev = (id, type = 'switch') => ({ id: `device:${id}`, kind: 'device', data: { name: id, type } });
  const link = (a, ap, b, bp) => ({ source: `device:${a}`, target: b.startsWith('ghost:') ? b : `device:${b}`, sourcePort: ap, targetPort: bp });
  const base = () => ({
    nodes: [dev('gw', 'gateway'), dev('core'), dev('edge1'), dev('edge2'), dev('ap1', 'access_point'), dev('lonely'),
      { id: 'ghost:phone', kind: 'ghost', data: { name: 'SEP01', guessedType: 'phone' } }],
    edges: [link('gw', '1', 'core', '1/1/1'), link('core', '1/1/2', 'edge1', '1/1/49'), link('core', '1/1/3', 'edge2', '1/1/49'),
      link('edge1', '1/1/2', 'ap1', 'eth0'), link('edge2', '1/1/5', 'ghost:phone', 'Port 1')],
  });

  test('a device that fails cuts off everything behind it, measured from the gateways', () => {
    const r = blastRadius(base(), { nodeId: 'device:core' });
    expect(r).toMatchObject({ linked: true, removedLinks: 3, basis: 'gateways', anchors: ['device:gw'] });
    expect(r.cutOff.sort()).toEqual(['device:ap1', 'device:edge1', 'device:edge2', 'ghost:phone']);
    expect(r.cutOff).not.toContain('device:lonely'); // no links: says nothing about dependency
  });

  test('a port that fails cuts off only what hangs off it', () => {
    const r = blastRadius(base(), { nodeId: 'device:edge1', port: '1/1/2' });
    expect(r).toMatchObject({ removedLinks: 1, cutOff: ['device:ap1'] });
    expect(blastRadius(base(), { nodeId: 'device:edge1', port: '1/1/9' }).removedLinks).toBe(0);
  });

  test('a redundant path keeps devices connected', () => {
    const g = base();
    g.edges.push(link('gw', '2', 'edge2', '1/1/50'), link('edge1', '1/1/50', 'edge2', '1/1/51'));
    expect(blastRadius(g, { nodeId: 'device:core' }).cutOff).toEqual([]);
  });

  test('without a gateway left, it measures from the largest piece', () => {
    const r = blastRadius(base(), { nodeId: 'device:gw' });
    expect(r).toMatchObject({ basis: 'largest-piece', anchors: [], cutOff: [] });
    expect(blastRadius(base(), { nodeId: 'device:edge2', anchors: ['device:core'] }).cutOff).toEqual(['ghost:phone']);
  });
});

describe('blast_radius tool', () => {
  const graph = {
    nodes: [
      { id: 'device:gw', kind: 'device', data: { name: 'gw', type: 'gateway' } },
      { id: `device:${SW1.id}`, kind: 'device', data: { name: 'core-1', type: 'switch' } },
      { id: `device:${SW2.id}`, kind: 'device', data: { name: 'edge-2', type: 'switch' } },
      { id: 'device:hidden', kind: 'device', data: { name: 'secret-sw', type: 'switch' } },
      { id: 'ghost:x', kind: 'ghost', data: { name: 'SEP01', guessedType: 'phone' } },
    ],
    edges: [
      { source: 'device:gw', target: `device:${SW1.id}`, sourcePort: '1', targetPort: '1/1/1' },
      { source: `device:${SW1.id}`, target: `device:${SW2.id}`, sourcePort: '1/1/2', targetPort: 'Gi0/1' },
      { source: `device:${SW1.id}`, target: 'device:hidden', sourcePort: '1/1/3', targetPort: '1' },
      { source: `device:${SW2.id}`, target: 'ghost:x', sourcePort: 'Gi0/5', targetPort: 'Port 1' },
    ],
  };

  test('names cut-off devices in scope, counts the rest, and counts clients and watched devices', async () => {
    topologyService.getGraph.mockResolvedValue(graph);
    mockPrisma.device.findMany
      .mockResolvedValueOnce([{ id: SW1.id }, { id: SW2.id }]) // resolveScope
      .mockResolvedValueOnce([SW1]); // resolveDevice
    mockPrisma.portClient.findMany.mockResolvedValue([{ mac: 'aa:aa:aa:aa:aa:01' }, { mac: 'aa:aa:aa:aa:aa:02' }]);
    watchedDevices.watchedByMac.mockResolvedValue(new Map([
      ['aa:aa:aa:aa:aa:01', { id: SW2.id, name: 'printer' }],
      ['aa:aa:aa:aa:aa:02', { id: 'w-out', name: 'other' }],
    ]));
    const r = await call('blast_radius', { device: 'core-1' }, access('viewer', ALL, { groupIds: ['g1'] }));
    expect(r.cutOff.devices).toEqual([{ id: SW2.id, name: 'edge-2', type: 'switch' }]);
    expect(r.cutOff.devicesOutsideScope).toBe(1);
    expect(r.cutOff.unmanagedNeighbors).toBe(1); // a count only, for a scoped caller
    expect(r.cutOff.wiredClients).toBe(2);
    expect(r.cutOff.watchedDevices).toEqual([{ id: SW2.id, name: 'printer' }]);
    expect(r.measuredFrom).toEqual([{ outsideScope: true }]);
    // Links only: the map's VLAN edge queries are skipped.
    expect(topologyService.getGraph).toHaveBeenCalledWith({ linksOnly: true });
    expect(mockPrisma.portClient.findMany.mock.calls[0][0].where).toEqual({
      state: { not: 'gone' }, OR: [{ deviceId: { in: [SW2.id] } }, { deviceId: SW1.id }],
    });
  });

  test('a port with no collected link is not found', async () => {
    topologyService.getGraph.mockResolvedValue(graph);
    mockPrisma.device.findMany.mockResolvedValueOnce([SW1]);
    const error = await call('blast_radius', { device: 'core-1', port: '1/1/40' }).catch((e) => e);
    expect(error.code).toBe('NOT_FOUND');
  });
});

describe('who_has_address', () => {
  test('refuses what is neither an IP nor a MAC', async () => {
    const error = await call('who_has_address', { address: 'printer' }).catch((e) => e);
    expect(error.code).toBe('INVALID_ARGUMENTS');
  });

  test('two MACs on one IP is a conflict; discovery is only for an unscoped caller', async () => {
    const at = new Date('2026-12-10T10:00:00Z');
    mockPrisma.portClient.findMany.mockResolvedValue([
      { device: { id: SW1.id, name: 'core-1' }, port: '1/1/5', portLabel: '1/1/5', mac: 'aa:aa:aa:aa:aa:01', ip: '10.0.0.50', state: 'present', lastSeen: at },
      { device: { id: SW1.id, name: 'core-1' }, port: '1/1/6', portLabel: '1/1/6', mac: 'aa:aa:aa:aa:aa:02', ip: '10.0.0.50', state: 'present', lastSeen: at },
    ]);
    mockPrisma.discoveryScan.findFirst.mockResolvedValue({ id: 's1', completedAt: at });
    mockPrisma.discoveredDevice.findFirst.mockResolvedValue({ ipAddress: '10.0.0.50', macAddress: 'AA-AA-AA-AA-AA-01', vendor: 'Acme' });
    const r = await call('who_has_address', { address: '10.0.0.50' });
    expect(r.conflict).toMatch(/2 different MACs/);
    expect(r.discovery).toMatchObject({ found: true, mac: 'aa:aa:aa:aa:aa:01', vendor: 'Acme' });

    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: SW1.id }]); // resolveScope
    const scoped = await call('who_has_address', { address: '10.0.0.50' }, access('viewer', ALL, { groupIds: ['g1'] }));
    expect(scoped.discovery).toBeUndefined();
    expect(mockPrisma.portClient.findMany.mock.calls[1][0].where).toEqual({ deviceId: { in: [SW1.id] }, ip: '10.0.0.50' });
  });

  test('a MAC in any notation is looked up normalized', async () => {
    await call('who_has_address', { address: 'AABB.CCDD.EEFF' });
    expect(mockPrisma.portClient.findMany.mock.calls[0][0].where).toEqual({ mac: 'aa:bb:cc:dd:ee:ff' });
  });
});

describe('port_details', () => {
  const port = {
    port: '1/1/5', label: '1/1/5', description: 'desk 12', linkUp: true, kind: 'access', uplink: false, macCount: 1,
    poe: null, stp: null, vlan: { mode: 'access', untagged: 20 }, cloudAlarms: [],
    note: { label: 'Desk 12', location: 'Floor 2', owner: 'Pat', notes: 'call first', kind: null },
    expected: null, goneCount: 1,
    clients: [{ mac: 'aa:aa:aa:aa:aa:01', ip: '10.0.0.50', hostname: 'pc-12', state: 'present', lastSeen: new Date() }],
    neighbors: [{ sysName: 'other-sw', portId: '1', device: { id: SW2.id, name: 'edge-2' } }],
  };
  const view = { lastSuccessAt: null, reads: [], ports: [port], port };

  test('clients and owners need the identity class; out-of-scope neighbors are names only', async () => {
    portView.getPort.mockResolvedValue(view);
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: SW1.id }]).mockResolvedValueOnce([SW1]);
    const r = await call('port_details', { device: 'core-1', port: '1/1/5' }, access('viewer', ['network'], { groupIds: ['g1'] }));
    expect(r.port.clients).toBeUndefined();
    expect(r.port).toMatchObject({ clientsPresent: 1, clientsGone: 1, note: { label: 'Desk 12', location: 'Floor 2' } });
    expect(r.port.note.owner).toBeUndefined();
    expect(r.port.neighbors[0]).toMatchObject({ name: 'other-sw', device: null });

    mockPrisma.device.findMany.mockResolvedValueOnce([SW1]);
    const full = await call('port_details', { device: 'core-1', port: '1/1/5' });
    expect(full.port.clients[0]).toMatchObject({ mac: 'aa:aa:aa:aa:aa:01', hostname: 'pc-12' });
    expect(full.port.note.owner).toBe('Pat');
    expect(full.port.neighbors[0].device).toEqual({ id: SW2.id, name: 'edge-2' });
  });

  test('without a port, one line per port with counts', async () => {
    portView.getPorts.mockResolvedValue(view);
    mockPrisma.device.findMany.mockResolvedValueOnce([SW1]);
    const r = await call('port_details', { device: 'core-1' });
    expect(r.ports).toEqual([expect.objectContaining({ port: '1/1/5', clients: 1, neighbors: ['other-sw'], noteLabel: 'Desk 12' })]);
  });
});

describe('activity and device_history', () => {
  test('a scoped caller reads only its devices, and nested references outside it are masked', async () => {
    activityService.list.mockResolvedValue({
      items: [{
        id: 'event:1', kind: 'event', type: 'connection.moved', deviceId: SW1.id, device: { id: SW1.id, name: 'core-1' },
        data: { from: { deviceId: 'out', name: 'secret-sw', port: '1' }, to: { deviceId: SW1.id, name: 'core-1', port: '2' } },
      }],
      nextBefore: null,
      categories: ['watched'],
    });
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: SW1.id }]);
    const r = await call('activity', { categories: ['watched'] }, access('viewer', ['inventory'], { groupIds: ['g1'] }));
    expect(activityService.list).toHaveBeenCalledWith(expect.objectContaining({ deviceIds: [SW1.id], categories: ['watched'] }));
    expect(r.items[0].data).toEqual({ from: { outsideScope: true }, to: { deviceId: SW1.id, name: 'core-1', port: '2' } });
  });

  test('Expected device alert text follows the identity class and the scope', async () => {
    const alert = {
      id: 'a1', rule: 'port.expected-client', severity: 'warning', status: 'open', port: '1/1/4', occurrences: 1,
      title: 'PRN-HR has moved off port 1/1/4 on core-1',
      message: 'PRN-HR (aa:bb:cc:dd:ee:ff), expected on port 1/1/4 on core-1, is now on secret-sw port 2.',
      data: { case: 'moved', port: '1/1/4', expectedMac: 'aa:bb:cc:dd:ee:ff', movedTo: { deviceId: 'out', port: '2' } },
      device: { id: SW1.id, name: 'core-1' },
    };
    mockPrisma.alert.findMany.mockResolvedValue([alert]);
    mockPrisma.alert.count.mockResolvedValue(1);
    const noIdentity = await call('list_alerts', {}, access('viewer', ['inventory', 'network']));
    expect(noIdentity.alerts[0]).toMatchObject({
      title: 'Expected device missing from port 1/1/4',
      message: 'The device pinned to this port is now on another port.',
    });
    expect(JSON.stringify(noIdentity)).not.toMatch(/PRN-HR|aa:bb:cc|secret-sw/);

    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: SW1.id }]);
    const scopedIdentity = await call('list_alerts', {}, access('viewer', ['inventory', 'identity'], { groupIds: ['g1'] }));
    expect(scopedIdentity.alerts[0].message).toBe('aa:bb:cc:dd:ee:ff, expected on port 1/1/4, is now on a switch outside this token\'s device scope.');
    expect(JSON.stringify(scopedIdentity)).not.toContain('secret-sw');

    const full = await call('list_alerts', {}, access('admin'));
    expect(full.alerts[0].message).toBe(alert.message);

    activityService.list.mockResolvedValue({
      items: [{
        id: 'alert:a1:opened', kind: 'alert', type: 'alert.opened', alertId: 'a1', rule: 'port.expected-client', deviceId: SW1.id,
        device: { id: SW1.id, name: 'core-1' }, title: alert.title, message: alert.message,
      }],
      nextBefore: null,
      categories: ['alert'],
    });
    mockPrisma.alert.findMany.mockResolvedValue([{ id: 'a1', data: alert.data }]);
    const feed = await call('activity', { categories: ['alert'] }, access('viewer', ['inventory']));
    expect(feed.items[0]).toMatchObject({ title: 'Expected device missing from port 1/1/4' });
    expect(JSON.stringify(feed)).not.toMatch(/PRN-HR|aa:bb:cc|secret-sw/);
  });

  test('port events need the network class', async () => {
    const error = await call('activity', { categories: ['port'] }, access('viewer', ['inventory'])).catch((e) => e);
    expect(error.code).toBe('INVALID_ARGUMENTS');
  });

  test('device_history keeps the newest segments and names the backup a change is measured from', async () => {
    const t = (h) => new Date(Date.UTC(2026, 11, 10, h));
    const segments = Array.from({ length: 120 }, (_, i) => ({ state: i % 2 ? 'online' : 'offline', from: t(0), to: t(1) }));
    historyService.getHistory.mockResolvedValue({
      from: t(0),
      to: t(23),
      availability: { uptimePct: 99 },
      lanes: [{ key: 'ping', label: 'Ping from NetHelper', segments, events: [{ data: { anything: 1 } }] }],
      markers: [{
        kind: 'backup', at: t(5), id: 'b2', status: 'success', trigger: 'scheduled', changed: true, changedSinceId: 'b1',
      }, { kind: 'restart', at: t(6), source: 'cloud' }],
    });
    mockPrisma.device.findMany.mockResolvedValueOnce([SW1]);
    const r = await call('device_history', { device: 'core-1', range: '7d' });
    expect(historyService.getHistory).toHaveBeenCalledWith(SW1.id, { range: '7d' });
    expect(r.lanes[0].segments).toHaveLength(100);
    expect(r.lanes[0].olderSegmentsOmitted).toBe(20);
    expect(r.lanes[0].events).toBeUndefined();
    expect(r.markers).toEqual([
      { kind: 'backup', at: t(5), backupId: 'b2', status: 'success', changed: true, changedSinceBackupId: 'b1' },
      { kind: 'restart', at: t(6) },
    ]);
  });
});

describe('list_checks', () => {
  test('a scoped caller sees only checks on its devices; standalone checks need no scope', async () => {
    mockPrisma.serviceCheck.findMany.mockResolvedValueOnce([{
      id: 'c1', name: 'Portal', type: 'http', host: null, port: 443, status: 'down', enabled: true, lastResult: 'HTTP 502',
      device: { id: 'd1', name: 'Web1', type: 'endpoint', category: 'server', ipAddress: '10.0.0.8' },
    }]);
    mockPrisma.serviceCheck.count.mockResolvedValueOnce(1);
    const r = await call('list_checks', { status: 'down' }, access('viewer', ['inventory'], { groupIds: ['g1'] }));
    const where = mockPrisma.serviceCheck.findMany.mock.calls.at(-1)[0].where;
    expect(where.AND[0]).toEqual({ deviceId: { in: expect.any(Array) } });
    expect(r.checks[0]).toMatchObject({ name: 'Portal', target: '10.0.0.8:443', status: 'down', typeLabel: 'Web page' });

    await call('list_checks', {}, access('viewer', ['inventory']));
    expect(mockPrisma.serviceCheck.findMany.mock.calls.at(-1)[0].where).toEqual({});
  });
});
