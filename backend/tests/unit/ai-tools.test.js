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
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/topology/topology.service', () => ({ getDeviceNeighbors: jest.fn() }));
jest.mock('../../src/services/ports/port-view.service', () => {
  class PortError extends Error {}
  return { search: jest.fn(), PortError };
});
jest.mock('../../src/services/config-backup.service', () => ({ getBackupContent: jest.fn() }));

const tools = require('../../src/services/ai/tools');
const { validateArgs } = require('../../src/services/ai/tools/schema');
const topologyService = require('../../src/services/topology/topology.service');
const portView = require('../../src/services/ports/port-view.service');
const configBackupService = require('../../src/services/config-backup.service');

const ALL = ['inventory', 'network', 'identity', 'config'];
const user = { id: 'u1', role: 'admin' };
const access = (role, dataClasses = ALL, deviceScope = null) => ({ role, dataClasses, deviceScope });
const call = (name, args, acc = access('admin')) => tools.callTool(name, args, { user, access: acc, via: 'mcp', tokenId: 't1' });

const SW1 = { id: '11111111-1111-4111-8111-111111111111', name: 'core-1', type: 'switch', vendor: 'aruba', platform: 'aos-cx', pingStatus: 'online', managementMode: 'direct', ipAddress: '10.0.0.1', deviceGroups: [] };
const SW2 = { id: '22222222-2222-4222-8222-222222222222', name: 'edge-2', type: 'switch', vendor: 'cisco', platform: 'ios-xe', pingStatus: 'offline', managementMode: 'direct', deviceGroups: [] };

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.device.findMany.mockResolvedValue([]);
});

describe('which tools a caller sees', () => {
  test('every tool is filtered by data class and role', () => {
    const names = (acc) => tools.visibleTools(acc).map((t) => t.name).sort();
    expect(names(access('admin'))).toEqual(['config_diff', 'device_neighbors', 'find_devices', 'fleet_summary', 'get_device', 'list_alerts', 'where_is']);
    expect(names(access('admin', ['inventory']))).toEqual(['find_devices', 'fleet_summary', 'get_device', 'list_alerts']);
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
