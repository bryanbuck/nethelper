/**
 * GET /metrics/check's verdicts (check.service.js): Nagios states from a
 * device's displayed status and its open alerts, and from the fleet's open
 * alerts; one line of output with performance data.
 */
const mockPrisma = {
  device: { findMany: jest.fn() },
  alert: { findMany: jest.fn(), count: jest.fn() },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const { check, result, worst } = require('../../src/services/metrics/check.service');

const ALL = { all: true, where: {}, whereVia: () => ({}) };
const resolveScope = async () => ALL;
const access = { role: 'viewer', deviceScope: null };

const device = (over = {}) => ({
  id: 'd1', name: 'core-sw1', ipAddress: '10.0.0.2', managementMode: 'direct', pingEnabled: true,
  pingStatus: 'online', pingResponseTime: 2, cloudStatus: 'offline', ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.alert.findMany.mockResolvedValue([]);
  mockPrisma.alert.count.mockResolvedValue(0);
});

describe('one device', () => {
  const run = (row, alerts = []) => {
    mockPrisma.device.findMany.mockResolvedValue(row ? [row] : []);
    mockPrisma.alert.findMany.mockResolvedValue(alerts);
    return check(access, { device: 'core-sw1' }, { resolveScope });
  };

  test('online is OK with the ping time as performance data', async () => {
    const r = await run(device());
    expect(r).toMatchObject({ state: 'OK', code: 0 });
    expect(r.output).toBe('NETHELPER OK - core-sw1 (10.0.0.2) is online, ping 2 ms | rtt=0.002s;;;0 open_alerts=0;;;0');
  });

  test.each([
    [{ pingStatus: 'offline' }, 'CRITICAL'],
    [{ managementMode: 'cloud', pingStatus: 'offline', cloudStatus: 'online' }, 'WARNING'],
    [{ pingStatus: null, cloudStatus: 'online', managementMode: 'cloud' }, 'OK'],
    [{ managementMode: 'cloud', pingEnabled: false, pingStatus: null, cloudStatus: 'offline' }, 'CRITICAL'],
    [{ managementMode: 'cloud', pingEnabled: false, pingStatus: 'offline', cloudStatus: 'online' }, 'OK'],
    [{ pingStatus: null, checkStatus: 'warning' }, 'WARNING'],
    [{ pingStatus: 'offline', checkStatus: 'online' }, 'OK'],
    [{ pingStatus: 'maintenance' }, 'OK'],
  ])('status %j → %s', async (over, state) => {
    expect((await run(device(over))).state).toBe(state);
  });

  test('no status at all (ping off, no cloud) is UNKNOWN and says why', async () => {
    const r = await run(device({ pingStatus: null, pingEnabled: false }));
    expect(r).toMatchObject({ state: 'UNKNOWN', code: 3 });
    expect(r.summary).toMatch(/no status for it \(ping is off, no cloud status\)/);
  });

  test('a direct device awaiting its first ping has no observed status', async () => {
    const r = await run(device({ pingStatus: null }));
    expect(r).toMatchObject({ state: 'UNKNOWN', code: 3 });
    expect(r.summary).toContain('not pinged yet');
  });

  test('turning ping off ignores the last reply and its latency', async () => {
    const r = await run(device({ pingEnabled: false }));
    expect(r.state).toBe('UNKNOWN');
    expect(r.output).not.toContain('rtt=');
  });

  test('an open alert raises the state; the worst wins', async () => {
    const warn = await run(device(), [{ severity: 'warning', title: 'Config backup failed' }]);
    expect(warn.state).toBe('WARNING');
    expect(warn.summary).toBe('core-sw1 (10.0.0.2) is online, ping 2 ms; 1 open alert: Config backup failed');
    const unknown = device({ pingStatus: null, pingEnabled: false });
    expect((await run(unknown, [{ severity: 'warning', title: 'x' }])).state).toBe('WARNING');
    expect((await run(unknown, [{ severity: 'critical', title: 'x' }])).state).toBe('CRITICAL');
    expect((await run(device({ pingStatus: 'offline' }), [{ severity: 'warning', title: 'x' }])).state).toBe('CRITICAL');
  });

  test('only open alerts of this device are read (acknowledged ones are someone\'s already)', async () => {
    await run(device());
    expect(mockPrisma.alert.findMany.mock.calls[0][0].where).toEqual({ deviceId: 'd1', status: 'open', severity: { in: ['critical', 'warning'] } });
  });

  test('device text cannot break the plugin line', async () => {
    const r = await run(device({ name: 'evil | name\nCRITICAL' }));
    expect(r.output.split('\n')).toHaveLength(1);
    expect(r.output.split('|')).toHaveLength(2);
  });

  test('a device named by its address is not named twice', async () => {
    expect((await run(device({ name: '10.0.0.2' }))).summary).toBe('10.0.0.2 is online, ping 2 ms');
  });

  test('no match is UNKNOWN', async () => {
    const r = await run(null);
    expect(r).toMatchObject({ state: 'UNKNOWN', code: 3, summary: 'No device matches "core-sw1"' });
  });

  test('two matches are UNKNOWN and name them', async () => {
    mockPrisma.device.findMany.mockResolvedValue([device(), device({ id: 'd2', ipAddress: '10.0.0.3' })]);
    const r = await check(access, { device: 'core-sw1' }, { resolveScope });
    expect(r.state).toBe('UNKNOWN');
    expect(r.summary).toMatch(/more than one device/);
  });

  test('a device outside the token\'s scope is not found', async () => {
    const scoped = { all: false, where: { id: { in: ['other'] } }, whereVia: () => ({ deviceId: { in: ['other'] } }) };
    mockPrisma.device.findMany.mockResolvedValue([]);
    const r = await check(access, { device: 'core-sw1' }, { resolveScope: async () => scoped });
    expect(r.state).toBe('UNKNOWN');
    expect(mockPrisma.device.findMany.mock.calls[0][0].where.AND[0]).toEqual({ id: { in: ['other'] } });
  });
});

describe('the fleet', () => {
  const run = ({ alerts = [], acknowledged = 0, devices = [] } = {}, scope = ALL) => {
    mockPrisma.alert.findMany.mockResolvedValue(alerts);
    mockPrisma.alert.count.mockResolvedValue(acknowledged);
    mockPrisma.device.findMany.mockResolvedValue(devices);
    return check(access, {}, { resolveScope: async () => scope });
  };
  const devices = [
    { managementMode: 'direct', pingStatus: 'online', cloudStatus: 'offline' },
    { managementMode: 'direct', pingStatus: 'offline', cloudStatus: 'offline' },
    { managementMode: 'cloud', pingStatus: 'offline', cloudStatus: 'online' },
    { managementMode: 'direct', pingStatus: null, cloudStatus: 'offline' },
  ];

  test('no open alerts is OK, with device counts as performance data', async () => {
    const r = await run({ devices, acknowledged: 2 });
    expect(r.state).toBe('OK');
    expect(r.output).toBe('NETHELPER OK - no open critical or warning alerts; 2 acknowledged; 4 devices: 1 online, 1 warning, 1 offline'
      + ' | devices=4;;;0 online=1;;;0 warning=1;;;0 offline=1;;;0 alerts_critical=0;;;0 alerts_warning=0;;;0 alerts_acknowledged=2;;;0');
  });

  test('fleet counts use deciding checks and cloud reports and ignore disabled pings', async () => {
    const r = await run({ devices: [
      device({ pingEnabled: false }),
      device({ pingStatus: null, checkStatus: 'warning' }),
      device({ managementMode: 'cloud', pingEnabled: false, pingStatus: null, cloudStatus: 'online' }),
    ] });
    expect(r.summary).toContain('3 devices: 1 online, 1 warning, 0 offline');
  });

  test('open alerts set the state by their worst severity', async () => {
    expect((await run({ alerts: [{ severity: 'warning', title: 'a' }] })).state).toBe('WARNING');
    const r = await run({ alerts: [{ severity: 'critical', title: 'core-sw1 is offline' }, { severity: 'warning', title: 'b' }] });
    expect(r.state).toBe('CRITICAL');
    expect(r.summary).toMatch(/^2 open alerts: core-sw1 is offline; b;/);
    expect(r.perfdata).toMatch(/alerts_critical=1;;;0 alerts_warning=1;;;0/);
  });

  test('more than three alerts are counted, not all listed', async () => {
    const alerts = Array.from({ length: 5 }, (_, i) => ({ severity: 'warning', title: `t${i}` }));
    expect((await run({ alerts })).summary).toMatch(/^5 open alerts: t0; t1; t2 and 2 more;/);
  });

  test('a scoped token counts only its devices\' alerts and devices', async () => {
    const scoped = { all: false, where: { id: { in: ['d1'] } }, whereVia: () => ({ deviceId: { in: ['d1'] } }) };
    await run({}, scoped);
    expect(mockPrisma.alert.findMany.mock.calls[0][0].where).toMatchObject({ deviceId: { in: ['d1'] }, status: 'open' });
    expect(mockPrisma.alert.count.mock.calls[0][0].where).toEqual({ deviceId: { in: ['d1'] }, status: 'acknowledged' });
    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({ id: { in: ['d1'] } });
  });
});

test('worst() and result()', () => {
  expect(worst('OK', 'UNKNOWN')).toBe('UNKNOWN');
  expect(worst('UNKNOWN', 'WARNING')).toBe('WARNING');
  expect(worst('CRITICAL', 'WARNING')).toBe('CRITICAL');
  expect(result('OK', 'fine')).toEqual({ state: 'OK', code: 0, summary: 'fine', perfdata: '', output: 'NETHELPER OK - fine' });
});
