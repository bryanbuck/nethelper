/**
 * The fleet Activity feed (services/activity.service.js): merges device
 * events, config changes and device alerts, leaves out starting states and
 * first captures, folds flaps, and pages by `before`.
 */
const mockPrisma = {
  device: { findMany: jest.fn() },
  deviceEvent: { findMany: jest.fn() },
  configBackup: { findMany: jest.fn(), groupBy: jest.fn() },
  configBaseline: { findMany: jest.fn() },
  alert: { findMany: jest.fn() },
  cloudAlarm: { findMany: jest.fn() },
  checkEvent: { findMany: jest.fn() },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const { list, collapse, parseOptions } = require('../../src/services/activity.service');

const t = (hhmm) => new Date(`2026-10-22T${hhmm}:00Z`);
const ev = (id, type, at, extra = {}) => ({
  id, deviceId: 'd1', type, port: null, data: { previous: 'x' }, source: 'ping', occurredAt: at, ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.deviceEvent.findMany.mockResolvedValue([]);
  mockPrisma.configBackup.findMany.mockResolvedValue([]);
  mockPrisma.configBackup.groupBy.mockResolvedValue([]);
  mockPrisma.configBaseline.findMany.mockResolvedValue([]);
  mockPrisma.alert.findMany.mockResolvedValue([]);
  mockPrisma.cloudAlarm.findMany.mockResolvedValue([]);
  mockPrisma.checkEvent.findMany.mockResolvedValue([]);
  mockPrisma.device.findMany.mockResolvedValue([{ id: 'd1', name: 'SW1', type: 'switch', vendor: 'aruba', platform: 'aos-cx' }]);
});

describe('parseOptions', () => {
  test('defaults leave port changes out', () => {
    expect(parseOptions({}).categories).toEqual(['status', 'restart', 'config', 'alert', 'cloud-alarm']);
  });
  test('bad input is refused', () => {
    expect(() => parseOptions({ categories: ['nope'] })).toThrow(/Unknown categories/);
    expect(() => parseOptions({ before: 'soon' })).toThrow(/ISO/);
  });
  test('limit is clamped', () => {
    expect(parseOptions({ limit: 9999 }).limit).toBe(200);
  });
});

describe('collapse', () => {
  const item = (id, type, at, port = null) => ({
    id, kind: 'event', category: type.startsWith('port.') ? 'port' : 'status', type, at, deviceId: 'd1', port,
  });

  test('repeats on one device/port within the window fold into one item', () => {
    const out = collapse([
      item('a', 'port.link.up', t('10:09'), '1/1/5'),
      item('b', 'port.link.down', t('10:05'), '1/1/5'),
      item('c', 'port.link.up', t('10:01'), '1/1/5'),
      item('d', 'port.link.up', t('10:04'), '1/1/6'),
    ]);
    expect(out).toEqual([
      expect.objectContaining({ id: 'a', count: 3, since: t('10:01') }),
      expect.not.objectContaining({ count: expect.anything() }),
    ]);
    expect(out[1].id).toBe('d');
  });

  test('a gap longer than the window starts a new item', () => {
    const out = collapse([item('a', 'ping.online', t('11:00')), item('b', 'ping.offline', t('10:00'))]);
    expect(out.map((i) => i.id)).toEqual(['a', 'b']);
  });

  test('restarts, config changes and alerts never fold', () => {
    const out = collapse([
      { ...item('a', 'device.restarted', t('10:02')), category: 'restart' },
      { ...item('b', 'device.restarted', t('10:01')), category: 'restart' },
      { id: 'c', kind: 'config', category: 'config', type: 'config.changed', at: t('10:00'), deviceId: 'd1' },
    ]);
    expect(out).toHaveLength(3);
  });
});

describe('list', () => {
  test('merges sources newest first and attaches devices', async () => {
    mockPrisma.deviceEvent.findMany.mockResolvedValue([ev('e1', 'ping.offline', t('10:00'))]);
    mockPrisma.configBackup.findMany.mockResolvedValue([
      { id: 'b1', deviceId: 'd1', deviceName: 'SW1', trigger: 'scheduled', createdAt: t('11:00'), warning: null },
    ]);
    mockPrisma.configBackup.groupBy.mockResolvedValue([{ deviceId: 'd1', _min: { createdAt: t('01:00') } }]);
    mockPrisma.alert.findMany.mockImplementation(({ orderBy }) => Promise.resolve(orderBy.firstSeenAt ? [{
      id: 'a1', rule: 'device.cloud-config', severity: 'warning', status: 'open', deviceId: 'd1', port: null,
      title: 'Out of sync', message: 'm', firstSeenAt: t('12:00'), resolvedAt: null, resolvedBy: null,
    }] : []));

    const { items, nextBefore } = await list({});
    expect(items.map((i) => i.id)).toEqual(['alert:a1:opened', 'backup:b1', 'event:e1']);
    expect(items[0].device).toEqual(expect.objectContaining({ name: 'SW1', vendor: 'aruba' }));
    expect(nextBefore).toBeNull();
  });

  test('status events must carry a previous state; port changes only on request', async () => {
    await list({});
    const where = mockPrisma.deviceEvent.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(where)).toContain('previous');
    expect(JSON.stringify(where)).not.toContain('port.');

    await list({ categories: ['port'] });
    expect(JSON.stringify(mockPrisma.deviceEvent.findMany.mock.calls[1][0].where)).toContain('port.');
  });

  test("a watched device's address changes and port moves are in the watched category, off by default", async () => {
    await list({});
    expect(JSON.stringify(mockPrisma.deviceEvent.findMany.mock.calls[0][0].where)).not.toContain('connection.moved');
    mockPrisma.device.findMany.mockResolvedValue([{ id: 'd1', name: 'Pi', type: 'endpoint', vendor: 'other', platform: null }]);
    mockPrisma.deviceEvent.findMany.mockResolvedValue([
      ev('e1', 'connection.moved', t('10:05'), { source: 'port-identity', data: { previous: 'SW1 1/1/10' } }),
    ]);
    const { items } = await list({ categories: ['watched'] });
    expect(JSON.stringify(mockPrisma.deviceEvent.findMany.mock.calls[1][0].where)).toContain('connection.moved');
    expect(items[0]).toMatchObject({ category: 'watched', type: 'connection.moved' });
  });

  test("a device's first successful backup is not a change", async () => {
    mockPrisma.configBackup.findMany.mockResolvedValue([
      { id: 'b2', deviceId: 'd1', deviceName: 'SW1', trigger: 'manual', createdAt: t('09:00') },
    ]);
    mockPrisma.configBackup.groupBy.mockResolvedValue([{ deviceId: 'd1', _min: { createdAt: t('09:00') } }]);
    const { items } = await list({ categories: ['config'] });
    expect(items).toEqual([]);
  });

  test('an accepted baseline is an item among the config changes', async () => {
    mockPrisma.configBaseline.findMany.mockResolvedValue([
      { id: 'bl1', deviceId: 'd1', backupId: 'b1', backupAt: t('08:00'), note: 'After the upgrade', acceptedAt: t('09:00'), acceptedByName: 'Ana' },
    ]);
    const { items } = await list({ categories: ['config'] });
    expect(items).toEqual([expect.objectContaining({
      id: 'baseline:bl1', kind: 'baseline', category: 'config', type: 'config.baseline-accepted', acceptedBy: 'Ana', note: 'After the upgrade',
    })]);
    await list({ categories: ['status'] });
    expect(mockPrisma.configBaseline.findMany).toHaveBeenCalledTimes(1);
  });

  test('ping/cloud offline alerts and merge resolutions are left out', async () => {
    await list({ categories: ['alert'] });
    const [opened, resolved] = mockPrisma.alert.findMany.mock.calls.map((c) => c[0].where);
    expect(opened.rule).toEqual({ notIn: ['device.offline', 'device.cloud-offline', 'device.watched-offline', 'check.failed', 'check.cert-expiring'] });
    expect(resolved.resolvedBy).toEqual({ not: 'merge' });
  });

  test('a full page returns nextBefore and keeps same-time items together', async () => {
    mockPrisma.deviceEvent.findMany.mockResolvedValue([
      ev('e1', 'device.restarted', t('10:03'), { deviceId: 'd1' }),
      ev('e2', 'device.restarted', t('10:02'), { deviceId: 'd2' }),
    ]);
    mockPrisma.configBackup.findMany.mockResolvedValue([
      { id: 'b1', deviceId: 'd3', deviceName: 'Gone', trigger: 'manual', createdAt: t('10:02') },
    ]);
    mockPrisma.configBackup.groupBy.mockResolvedValue([{ deviceId: 'd3', _min: { createdAt: t('01:00') } }]);

    const { items, nextBefore } = await list({ limit: 2 });
    expect(items.map((i) => i.id)).toEqual(['event:e1', 'event:e2', 'backup:b1']);
    expect(nextBefore).toBe(t('10:02').toISOString());
    // A deleted device keeps the name its backup recorded.
    expect(items[2].device).toEqual({ id: 'd3', name: 'Gone', deleted: true });
  });

  test('before pages strictly older; vendor narrows to its devices and its cloud', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: 'd9' }]);
    await list({ vendor: 'juniper', before: t('10:00').toISOString() });
    const where = mockPrisma.deviceEvent.findMany.mock.calls[0][0].where;
    expect(where.deviceId).toEqual({ in: ['d9'] });
    expect(where.occurredAt).toEqual({ lt: t('10:00') });
    // A site-level alarm counts for the vendor of the cloud that raised it.
    expect(mockPrisma.cloudAlarm.findMany.mock.calls[0][0].where).toEqual({
      OR: [{ deviceId: { in: ['d9'] } }, { deviceId: null, provider: { in: ['juniper_mist'] } }],
      raisedAt: { lt: t('10:00') },
    });
  });

  test('a watched-device category narrows to those watched devices, adds the watched category, drops site-level alarms', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: 'p1' }]);
    const { categories } = await list({ watchedCategory: 'printer' });
    expect(categories).toContain('watched');
    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({ type: 'endpoint', category: 'printer' });
    expect(mockPrisma.deviceEvent.findMany.mock.calls[0][0].where.deviceId).toEqual({ in: ['p1'] });
    expect(mockPrisma.cloudAlarm.findMany.mock.calls[0][0].where).toEqual({ deviceId: { in: ['p1'] } });

    // Categories asked for explicitly are kept as they are.
    jest.clearAllMocks();
    mockPrisma.device.findMany.mockResolvedValueOnce([]);
    expect((await list({ watchedCategory: 'camera', categories: ['alert'] })).categories).toEqual(['alert']);
  });

  test('a device group narrows to its members and drops site-level alarms', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: 'g1' }]);
    await list({ groupId: 'grp', vendor: 'juniper' });
    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({ vendor: 'juniper', deviceGroups: { some: { id: 'grp' } } });
    expect(mockPrisma.alert.findMany.mock.calls[0][0].where.deviceId).toEqual({ in: ['g1'] });
    expect(mockPrisma.cloudAlarm.findMany.mock.calls[0][0].where).toEqual({ deviceId: { in: ['g1'] } });
  });

  test('a device picked together with a group or vendor must match both', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([]);
    await list({ deviceId: 'd1', groupId: 'grp' });
    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({ id: 'd1', deviceGroups: { some: { id: 'grp' } } });
    expect(mockPrisma.deviceEvent.findMany.mock.calls[0][0].where.deviceId).toEqual({ in: [] });
  });

  test('text matches the device or the item\'s own words, on top of the other filters', async () => {
    const text = { contains: 'core', mode: 'insensitive' };
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: 'd9' }]).mockResolvedValueOnce([{ id: 'd1' }]);
    await list({ vendor: 'juniper', q: ' core ', categories: ['status', 'config', 'alert', 'cloud-alarm', 'check'] });
    expect(mockPrisma.device.findMany.mock.calls[1][0].where).toEqual({ OR: [{ name: text }, { ipAddress: text }] });
    const by = (...own) => [{ OR: [{ deviceId: { in: ['d1'] } }, ...own] }];
    const where = (model) => mockPrisma[model].findMany.mock.calls[0][0].where;

    expect(where('deviceEvent')).toMatchObject({ deviceId: { in: ['d9'] }, AND: by({ port: text }) });
    expect(where('configBackup')).toMatchObject({ deviceId: { in: ['d9'] }, AND: by({ deviceName: text }) });
    expect(where('alert').AND).toEqual(by({ title: text }, { message: text }, { port: text }));
    expect(where('checkEvent').AND).toEqual(by({ check: { name: text } }, { message: text }));
    // The vendor's own OR on alarms stays beside the text's.
    expect(where('cloudAlarm')).toMatchObject({ OR: expect.any(Array), AND: by({ name: text }, { summary: text }, { siteName: text }) });
  });

  test("LIKE's wildcards in the text are taken literally", async () => {
    await list({ q: 'AP_1%' });
    expect(mockPrisma.device.findMany.mock.calls[0][0].where.OR[0].name.contains).toBe('AP\\_1\\%');
  });

  test('blank text is no filter', async () => {
    await list({ q: '   ' });
    expect(mockPrisma.deviceEvent.findMany.mock.calls[0][0].where).not.toHaveProperty('AND');
  });

  test('deviceIds (an AI caller\'s scope) narrows every source and drops site-level alarms', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: 'd9' }, { id: 'd2' }]);
    await list({ vendor: 'juniper', deviceIds: ['d1', 'd2'] });
    expect(mockPrisma.deviceEvent.findMany.mock.calls[0][0].where.deviceId).toEqual({ in: ['d2'] });
    expect(mockPrisma.cloudAlarm.findMany.mock.calls[0][0].where).toEqual({ deviceId: { in: ['d2'] } });

    jest.clearAllMocks();
    await list({ deviceId: 'd9', deviceIds: ['d1'] });
    expect(mockPrisma.deviceEvent.findMany.mock.calls[0][0].where.deviceId).toEqual({ in: [] });
    expect(mockPrisma.alert.findMany.mock.calls[0][0].where.deviceId).toEqual({ in: [] });

    jest.clearAllMocks();
    await list({ deviceIds: ['d1'] });
    expect(mockPrisma.configBackup.findMany.mock.calls[0][0].where.deviceId).toEqual({ in: ['d1'] });
  });

  test('cloud alarms: raised and cleared items; repeats on one subject fold', async () => {
    const row = (id, at, extra = {}) => ({
      id, provider: 'aruba_central', name: 'OSPF Peer Down', category: 'Routing', severity: 'warning', stateful: true,
      status: 'cleared', deviceId: 'd1', siteName: 'HQ', summary: `peer ${id} down`, count: 1, raisedAt: at,
      clearedAt: t('11:00'), clearedReason: 'Due to clear alert timer configuration', data: {}, ...extra,
    });
    mockPrisma.cloudAlarm.findMany.mockImplementation(async ({ orderBy }) => (orderBy.raisedAt
      ? [row('c3', t('10:04')), row('c2', t('10:02')), row('c1', t('10:00')), row('s1', t('09:00'), { deviceId: null, status: 'active', clearedAt: null })]
      : [row('c3', t('10:04'))]));

    const { items } = await list({ categories: ['cloud-alarm'] });
    expect(items.map((i) => [i.id, i.count])).toEqual([
      ['cloud-alarm:c3:cleared', undefined],
      ['cloud-alarm:c3:raised', 3],
      ['cloud-alarm:s1:raised', undefined],
    ]);
    expect(items[0]).toMatchObject({ clearedReason: 'Due to clear alert timer configuration', provider: 'aruba_central' });
    expect(items[2]).toMatchObject({ device: null, siteName: 'HQ' });
  });
});

describe('service checks', () => {
  test('off by default; when asked, changes appear without first results and repeats fold', async () => {
    await list({});
    expect(mockPrisma.checkEvent.findMany).not.toHaveBeenCalled();

    mockPrisma.checkEvent.findMany.mockResolvedValue([
      { id: 'e3', checkId: 'c1', deviceId: 'd1', status: 'up', previous: 'down', message: 'HTTP 200', occurredAt: t('10:08'), check: { name: 'Portal', type: 'http' } },
      { id: 'e2', checkId: 'c1', deviceId: 'd1', status: 'down', previous: 'up', message: 'HTTP 502', occurredAt: t('10:05'), check: { name: 'Portal', type: 'http' } },
      { id: 'e1', checkId: 'c2', deviceId: null, status: 'down', previous: 'up', message: 'NXDOMAIN', occurredAt: t('10:00'), check: { name: 'DNS', type: 'dns' } },
    ]);
    const { items } = await list({ categories: ['check'] });
    const where = mockPrisma.checkEvent.findMany.mock.calls[0][0].where;
    expect(where.previous).toEqual({ notIn: ['unknown'] });
    expect(where.status).toEqual({ not: 'unknown' });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      kind: 'check', type: 'check.up', checkName: 'Portal', count: 2, device: { id: 'd1' },
    });
    expect(items[1]).toMatchObject({ checkId: 'c2', device: null, message: 'NXDOMAIN' });
  });

  test("a check's alerts stay out of the alert category", async () => {
    await list({ categories: ['alert'] });
    const where = mockPrisma.alert.findMany.mock.calls[0][0].where;
    expect(where.rule.notIn).toEqual(expect.arrayContaining(['check.failed', 'check.cert-expiring']));
  });
});
