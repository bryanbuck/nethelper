/**
 * GET /devices listing: the unpaged list stays an array, a page uses
 * skip/take with a whitelisted orderBy, and carries the filtered total plus a
 * fleet-wide status summary. Prisma is mocked.
 */
const mockPrisma = {
  device: {
    findMany: jest.fn(async () => []),
    count: jest.fn(async () => 0),
  },
};

jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/alert.service', () => ({ raise: jest.fn(), clear: jest.fn() }));

const deviceService = require('../../src/services/device.service');
const { effectiveStatus, statusWhere } = require('../../src/utils/device-status');

const row = (over = {}) => ({
  id: 'd1', name: 'sw-1', managementMode: 'direct', pingStatus: 'online', cloudStatus: 'offline', ...over,
});

describe('deviceService.getDevices', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.device.findMany.mockResolvedValue([row()]);
    mockPrisma.device.count.mockResolvedValue(5);
  });

  test('without a limit, returns every matching row as an array', async () => {
    const result = await deviceService.getDevices({});

    expect(Array.isArray(result)).toBe(true);
    expect(result[0].status).toBe('online');
    const args = mockPrisma.device.findMany.mock.calls[0][0];
    expect(args.skip).toBeUndefined();
    expect(args.take).toBeUndefined();
    expect(args.orderBy).toEqual([{ name: 'asc' }, { id: 'asc' }]);
    expect(mockPrisma.device.count).not.toHaveBeenCalled();
  });

  test('a page skips the earlier pages and takes one page (explicit sort)', async () => {
    await deviceService.getDevices({}, { page: 3, limit: 25, sortBy: 'name' });

    const args = mockPrisma.device.findMany.mock.calls[0][0];
    expect(args.skip).toBe(50);
    expect(args.take).toBe(25);
  });

  test('the default order lists unacknowledged problems first, one page across the groups', async () => {
    // group sizes: unacknowledged offline 4, warning 2, acknowledged offline 3, rest 10
    const sizes = [4, 2, 3, 10];
    let n = 0;
    mockPrisma.device.count.mockImplementation(async () => sizes[n++ % 4]);
    let call = 0;
    const groupOrder = [1, 2, 3]; // the groups that get read: warning, acknowledged offline, the rest
    mockPrisma.device.findMany.mockImplementation(async ({ skip, take }) => {
      const length = Math.min(take, sizes[groupOrder[call++]] - skip);
      return Array.from({ length }, (_, i) => row({ id: `r${skip}-${i}` }));
    });

    await deviceService.getDevices({}, { page: 2, limit: 5 }); // rows 5-9: 1 warning (skip 1), 3 acked (skip 0), 1 rest

    const calls = mockPrisma.device.findMany.mock.calls.map(([a]) => ({ skip: a.skip, take: a.take }));
    // page 2 starts at row 5: the group of 4 is skipped; warning (offset 4) gives its 2nd row
    expect(calls).toEqual([{ skip: 1, take: 5 }, { skip: 0, take: 4 }, { skip: 0, take: 1 }]);
    expect(mockPrisma.device.findMany).toHaveBeenCalledTimes(3);
    const first = mockPrisma.device.findMany.mock.calls[0][0];
    expect(first.orderBy).toEqual([{ name: 'asc' }, { id: 'asc' }]);
    const groups = mockPrisma.device.findMany.mock.calls.map(([a]) => JSON.stringify(a.where.AND[1]));
    expect(groups[0]).toEqual(JSON.stringify(statusWhere('warning')));
    expect(groups[1]).toContain('offlineAckedAt');
  });

  test('the default order puts every device in exactly one group, under SQL NULL rules', async () => {
    // Evaluates the where shapes as SQL does: a comparison with NULL is NULL,
    // and NOT NULL is still NULL, so a row matches only where the result is true.
    const sql = (where, r) => {
      const all = (results) => (results.includes(false) ? false : results.includes(null) ? null : true);
      const any = (results) => (results.includes(true) ? true : results.includes(null) ? null : false);
      if (where.AND) return all(where.AND.map((w) => sql(w, r)));
      if (where.OR) return any(where.OR.map((w) => sql(w, r)));
      if (where.NOT) {
        const inner = sql(where.NOT, r);
        return inner === null ? null : !inner;
      }
      return all(Object.entries(where).map(([key, value]) => {
        if (value === null) return r[key] === null;
        if (value && typeof value === 'object' && 'not' in value && value.not === null) return r[key] !== null;
        if (r[key] === null) return null;
        return r[key] === value;
      }));
    };
    mockPrisma.device.findMany.mockResolvedValue([]);
    await deviceService.getDevices({});
    const groups = mockPrisma.device.findMany.mock.calls.map(([a]) => a.where);
    expect(groups).toHaveLength(4);
    const expected = (r) => {
      const status = effectiveStatus(r);
      if (status === 'offline') return r.offlineAckedAt ? 2 : 0;
      return status === 'warning' ? 1 : 3;
    };

    const statuses = ['online', 'offline', 'warning', 'maintenance'];
    for (const pingStatus of [null, ...statuses]) {
      for (const cloudStatus of statuses) {
        for (const managementMode of ['cloud', 'direct']) {
          for (const offlineAckedAt of [null, new Date(0)]) {
            // checkStatus: a deciding service check (watched devices), NULL otherwise
            for (const checkStatus of [null, 'online', 'offline', 'warning']) {
              const r = {
                pingStatus, cloudStatus, managementMode, offlineAckedAt, checkStatus,
              };
              const hits = groups.map((g, i) => (sql(g, r) === true ? i : -1)).filter((i) => i >= 0);
              expect([r, hits]).toEqual([r, [expected(r)]]);
            }
          }
        }
      }
    }
  });

  test('sorts by a whitelisted column, with id as the tie-break', async () => {
    await deviceService.getDevices({}, { limit: 10, sortBy: 'name', sortOrder: 'desc' });

    expect(mockPrisma.device.findMany.mock.calls[0][0].orderBy)
      .toEqual([{ name: 'desc' }, { id: 'asc' }]);
  });

  test('status sorts by ping, then cloud status', async () => {
    await deviceService.getDevices({}, { limit: 10, sortBy: 'status', sortOrder: 'asc' });

    expect(mockPrisma.device.findMany.mock.calls[0][0].orderBy).toEqual([
      { pingStatus: { sort: 'asc', nulls: 'last' } },
      { cloudStatus: 'asc' },
      { id: 'asc' },
    ]);
  });

  test('an unknown sort key falls back to the default order', async () => {
    await deviceService.getDevices({}, { limit: 10, sortBy: 'password', sortOrder: 'desc' });

    expect(mockPrisma.device.findMany.mock.calls[0][0].orderBy)
      .toEqual([{ name: 'asc' }, { id: 'asc' }]);
  });

  test.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('a built-in name as sort key (%s) falls back too', async (sortBy) => {
    await deviceService.getDevices({}, { limit: 10, sortBy, sortOrder: 'desc' });

    expect(mockPrisma.device.findMany.mock.calls[0][0].orderBy)
      .toEqual([{ name: 'asc' }, { id: 'asc' }]);
  });

  test('a page returns the filtered total and a fleet-wide summary', async () => {
    mockPrisma.device.count.mockImplementation(async (args = {}) => {
      if (args.where === undefined) return 40;
      if (JSON.stringify(args.where) === JSON.stringify({ AND: [{ type: { in: ['switch'] } }] })) return 12;
      if (JSON.stringify(args.where) === JSON.stringify(statusWhere('online'))) return 30;
      if (JSON.stringify(args.where) === JSON.stringify(statusWhere('offline'))) return 7;
      if (JSON.stringify(args.where) === JSON.stringify(statusWhere('warning'))) return 3;
      if (JSON.stringify(args.where) === JSON.stringify(statusWhere('unknown'))) return 2;
      return 1; // one row per default-order group
    });

    const result = await deviceService.getDevices({ type: 'switch' }, { page: 1, limit: 10 });

    expect(result.devices.length).toBeGreaterThan(0);
    expect(result.total).toBe(12);
    expect(result.summary).toEqual({
      total: 40, online: 30, offline: 7, warning: 3, unknown: 2,
    });
  });

  test('search also matches model, location and MAC', async () => {
    await deviceService.getDevices({ search: '6200' });

    const fields = mockPrisma.device.findMany.mock.calls[0][0].where.AND[0].AND[0].OR.map((c) => Object.keys(c)[0]);
    expect(fields).toEqual(expect.arrayContaining(['name', 'serial', 'ipAddress', 'model', 'location', 'macAddress']));
  });
});

describe('deviceService.findSameIpDevices', () => {
  beforeEach(() => jest.clearAllMocks());

  test('lists other devices with the IP, with their displayed status', async () => {
    mockPrisma.device.findMany.mockResolvedValue([
      row({ id: 'd2', name: 'Sw-CoreA', managementMode: 'cloud', pingStatus: 'online', cloudStatus: 'online' }),
    ]);

    const others = await deviceService.findSameIpDevices({ id: 'd1', ipAddress: '192.168.252.4' });

    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({ ipAddress: '192.168.252.4', id: { not: 'd1' } });
    expect(others).toEqual([expect.objectContaining({ id: 'd2', name: 'Sw-CoreA', status: 'online' })]);
  });

  test('a device without an IP has none, without a query', async () => {
    expect(await deviceService.findSameIpDevices({ id: 'd1', ipAddress: null })).toEqual([]);
    expect(mockPrisma.device.findMany).not.toHaveBeenCalled();
  });
});

describe('deviceService.getLocations', () => {
  beforeEach(() => jest.clearAllMocks());

  test('distinct, trimmed, sorted, scoped to the class', async () => {
    mockPrisma.device.findMany.mockResolvedValue([{ location: 'Lab ' }, { location: 'Bldg 1' }, { location: 'Lab' }, { location: '  ' }]);

    expect(await deviceService.getLocations('network')).toEqual(['Bldg 1', 'Lab']);
    const args = mockPrisma.device.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ type: { not: 'endpoint' }, location: { not: null } });
    expect(args.distinct).toEqual(['location']);
  });
});
