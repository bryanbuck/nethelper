/**
 * config-drift.service: a device's newest backup against its approved
 * baseline. The database is a small in-memory stand-in, the config files are
 * real files in a temp folder; nothing contacts a device.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const mockDb = {};
const mockTable = (name) => mockDb[name];
const mockMatch = (row, where = {}) => Object.entries(where).every(([k, v]) => {
  if (v?.in) return v.in.includes(row[k]);
  if (v?.not) return row[k] !== v.not;
  return (row[k] ?? null) === v;
});
const mockSorted = (rows, orderBy) => {
  if (!orderBy) return rows;
  const [[key, dir]] = Object.entries(orderBy);
  if (key === 'name') return rows;
  return [...rows].sort((a, b) => (dir === 'desc' ? -1 : 1) * (a[key] - b[key]));
};
const mockModel = (name) => ({
  findUnique: jest.fn(async ({ where }) => mockTable(name).find((r) => mockMatch(r, where)) || null),
  findFirst: jest.fn(async ({ where, orderBy, include }) => {
    const row = mockSorted(mockTable(name).filter((r) => mockMatch(r, where)), orderBy)[0];
    if (!row) return null;
    return include ? {
      ...row,
      backup: mockDb.configBackup.find((b) => b.id === row.backupId) || null,
      device: mockDb.device.find((d) => d.id === row.deviceId),
    } : { ...row };
  }),
  findMany: jest.fn(async ({ where, orderBy, take } = {}) => mockSorted(mockTable(name).filter((r) => mockMatch(r, where)), orderBy).slice(0, take)),
  create: jest.fn(async ({ data }) => {
    const row = { id: `${name}-${mockTable(name).length + 1}`, replacedAt: null, ...data };
    mockTable(name).push(row);
    return row;
  }),
  update: jest.fn(async ({ where, data }) => Object.assign(mockTable(name).find((r) => mockMatch(r, where)), data)),
  updateMany: jest.fn(async ({ where, data }) => {
    const rows = mockTable(name).filter((r) => mockMatch(r, where));
    rows.forEach((r) => Object.assign(r, data));
    return { count: rows.length };
  }),
  deleteMany: jest.fn(async ({ where }) => { mockDb[name] = mockTable(name).filter((r) => !mockMatch(r, where)); }),
  upsert: jest.fn(async ({ where, create, update }) => {
    const row = mockTable(name).find((r) => mockMatch(r, where));
    if (row) return Object.assign(row, update);
    mockTable(name).push({ ...create });
    return create;
  }),
});
const mockPrisma = {
  device: mockModel('device'),
  configBackup: mockModel('configBackup'),
  configBaseline: mockModel('configBaseline'),
  configDriftState: mockModel('configDriftState'),
  $transaction: jest.fn(async (work) => (typeof work === 'function' ? work(mockPrisma) : Promise.all(work))),
  // The newest successful backup of each device.
  $queryRaw: jest.fn(async (_sql, ids) => ids.map((id) => mockSorted(mockDb.configBackup.filter((b) => b.deviceId === id && b.status === 'success'), { createdAt: 'desc' })[0])
    .filter(Boolean).map(({ deviceId, id, createdAt, warning = null }) => ({ deviceId, id, createdAt, warning }))),
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/alert.service', () => ({ raise: jest.fn(), clear: jest.fn() }));
jest.mock('../../src/services/audit.service', () => ({ record: jest.fn() }));

const alertService = require('../../src/services/alert.service');
const audit = require('../../src/services/audit.service');
const logger = require('../../src/utils/logger');
const drift = require('../../src/services/config-drift.service');

const USER = { id: 'u1', name: 'Ana', role: 'operator' };
const DAY = 24 * 3600 * 1000;
const NOW = Date.now();
const daysAgo = (n) => new Date(NOW - n * DAY);
const cli = (description, version = 'FL.10.16.1006') => `!Version AOS-CX ${version}\nhostname SW\ninterface 1/1/1\n    description ${description}\n`;

let dir;
/** A stored backup. files: { cli, structured } texts. */
function addBackup(id, at, files, extra = {}) {
  const artifacts = Object.entries(files).map(([kind, text]) => {
    const filePath = path.join(dir, `${id}.${kind}`);
    fs.writeFileSync(filePath, text);
    return { kind, format: kind === 'cli' ? 'cli-text' : 'aoscx-json', filePath, checksum: `sum:${text}`, sizeBytes: text.length };
  });
  mockDb.configBackup.push({ id, deviceId: 'd1', deviceName: 'SW1', status: 'success', createdAt: at, warning: null, artifacts, ...extra });
}
const accept = (backupId, extra = {}) => drift.accept({ backupId, user: USER, ...extra });
const stored = () => mockDb.configDriftState[0];

beforeEach(() => {
  jest.clearAllMocks();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nethelper-drift-'));
  Object.assign(mockDb, {
    device: [{ id: 'd1', name: 'SW1', type: 'switch', vendor: 'aruba', platform: 'aos-cx', managementMode: 'direct', ipAddress: '192.0.2.1', apiCredentialId: 'c1' }],
    configBackup: [], configBaseline: [], configDriftState: [],
  });
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  jest.restoreAllMocks();
});

describe('comparing', () => {
  test('without a baseline nothing is stored and nothing alerts', async () => {
    addBackup('b1', daysAgo(1), { cli: cli('Printer') });
    expect(await drift.evaluate('d1')).toBeNull();
    expect(mockDb.configDriftState).toEqual([]);
    expect(alertService.raise).not.toHaveBeenCalled();
  });

  test('a matching backup, a drifted one, and back again', async () => {
    addBackup('b1', daysAgo(3), { cli: cli('Printer') });
    await accept('b1');
    expect(stored()).toMatchObject({ state: 'matches', backupId: 'b1', driftSince: null, reason: null });

    addBackup('b2', daysAgo(2), { cli: cli('Camera') });
    await drift.evaluate('d1');
    expect(stored()).toMatchObject({ state: 'drifted', backupId: 'b2', driftSince: daysAgo(2), linesAdded: 1, linesRemoved: 1 });

    addBackup('b3', daysAgo(1), { cli: cli('Camera 2') });
    await drift.evaluate('d1');
    expect(stored()).toMatchObject({ state: 'drifted', backupId: 'b3', driftSince: daysAgo(2) });

    addBackup('b4', daysAgo(0), { cli: cli('Printer') });
    alertService.clear.mockClear();
    await drift.evaluate('d1');
    expect(stored()).toMatchObject({ state: 'matches', driftSince: null, linesAdded: null });
    expect(alertService.clear).toHaveBeenCalledWith('config.drifted', { subjectKey: 'device:d1', deviceId: 'd1' });
  });

  test('a firmware version line alone is not drift', async () => {
    addBackup('b1', daysAgo(2), { cli: cli('Printer') });
    await accept('b1');
    addBackup('b2', daysAgo(1), { cli: cli('Printer', 'FL.10.16.1060') });
    await drift.evaluate('d1');
    expect(stored()).toMatchObject({ state: 'matches', backupId: 'b2' });
  });

  test('the alert says how much, never what', async () => {
    addBackup('b1', daysAgo(2), { cli: cli('Printer') });
    await accept('b1');
    addBackup('b2', daysAgo(1), { cli: cli('hunter2') });
    await drift.evaluate('d1');
    const [rule, payload, options] = alertService.raise.mock.calls[0];
    expect(rule).toBe('config.drifted');
    expect(payload.message).toContain('1 line added, 1 removed');
    expect(options).toEqual({ bump: false });
    expect(JSON.stringify(alertService.raise.mock.calls)).not.toMatch(/hunter2|Printer|description/);
    expect(JSON.stringify(mockDb.configDriftState)).not.toMatch(/hunter2|Printer/);
  });

  test('a backup without the kind approved is not compared: the last result stands, and says so', async () => {
    addBackup('b1', daysAgo(3), { cli: cli('Printer'), structured: '{"a":1}' });
    await accept('b1');
    addBackup('b2', daysAgo(2), { cli: cli('Camera'), structured: '{"a":2}' });
    await drift.evaluate('d1');
    addBackup('b3', daysAgo(1), { structured: '{"a":3}' });
    await drift.evaluate('d1');
    expect(stored()).toMatchObject({ state: 'drifted', backupId: 'b2', backupAt: daysAgo(2), reason: 'kind-missing' });
  });

  test('a baseline older than every backup still kept in view compares with itself', async () => {
    addBackup('b1', daysAgo(5), { cli: cli('Printer') });
    await accept('b1');
    mockPrisma.configBackup.findMany.mockResolvedValueOnce([{ id: 'b9', createdAt: daysAgo(1), artifacts: [{ kind: 'structured' }] }]);
    await drift.evaluate('d1');
    expect(stored()).toMatchObject({ state: 'matches', backupId: 'b1', reason: 'kind-missing' });
  });

  test('approving an older backup finds when the drift began', async () => {
    addBackup('b1', daysAgo(6), { cli: cli('Old') });
    addBackup('b2', daysAgo(5), { cli: cli('Printer') });
    addBackup('b3', daysAgo(4), { cli: cli('Camera') });
    addBackup('b4', daysAgo(3), { cli: cli('Printer') });
    addBackup('b5', daysAgo(2), { cli: cli('Camera') });
    addBackup('b6', daysAgo(1), { cli: cli('Camera 2') });
    await accept('b2');
    expect(stored()).toMatchObject({ state: 'drifted', backupId: 'b6', driftSince: daysAgo(2) });
  });

  test('a missing file leaves the last result and never fails the caller', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    addBackup('b1', daysAgo(2), { cli: cli('Printer') });
    await accept('b1');
    addBackup('b2', daysAgo(1), { cli: cli('Camera') });
    fs.unlinkSync(path.join(dir, 'b2.cli'));
    await expect(drift.evaluateSafely('d1')).resolves.toBeNull();
    expect(stored()).toMatchObject({ state: 'matches', backupId: 'b1', reason: 'unreadable' });
  });

  test('a backup from before artifacts existed can be approved and compared', async () => {
    const filePath = path.join(dir, 'old.cfg');
    fs.writeFileSync(filePath, cli('Printer'));
    mockDb.configBackup.push({ id: 'b0', deviceId: 'd1', status: 'success', createdAt: daysAgo(3), format: 'cli-text', filePath, checksum: 'x', artifacts: [] });
    await accept('b0');
    expect(stored()).toMatchObject({ state: 'matches', backupId: 'b0' });
  });
});

describe('baselines', () => {
  beforeEach(() => {
    addBackup('b1', daysAgo(3), { structured: '{"a":1}', cli: cli('Printer') });
    addBackup('b2', daysAgo(2), { cli: cli('Camera') });
  });

  test('accepting records who, what and why, and replaces the current one', async () => {
    await accept('b1', { note: '  after the audit ' });
    await accept('b2');
    expect(mockDb.configBaseline).toHaveLength(2);
    expect(mockDb.configBaseline[0]).toMatchObject({ backupId: 'b1', kind: 'cli', note: 'after the audit', acceptedById: 'u1', acceptedByName: 'Ana' });
    expect(mockDb.configBaseline[0].replacedAt).toBeInstanceOf(Date);
    expect(mockDb.configBaseline[1]).toMatchObject({ backupId: 'b2', replacedAt: null, note: null });
    expect(audit.record).toHaveBeenCalledTimes(2);
    expect(audit.record.mock.calls[1][0]).toMatchObject({ action: 'config-baseline.accepted', userId: 'u1', changes: { deviceId: 'd1', backupId: 'b2', replaced: 'configBaseline-1' } });
    expect(stored()).toMatchObject({ baselineId: 'configBaseline-2', state: 'matches' });
  });

  test.each([
    ['an unknown backup', () => {}, 'nope', 404],
    ['a failed backup', () => mockDb.configBackup.push({ id: 'bad', deviceId: 'd1', status: 'failed', createdAt: daysAgo(1), artifacts: [] }), 'bad', 400],
    ['a deleted device', () => { mockDb.device = []; }, 'b1', 409],
    ['a missing file', () => fs.unlinkSync(path.join(dir, 'b2.cli')), 'b2', 409],
  ])('refuses %s', async (_label, arrange, backupId, statusCode) => {
    arrange();
    await expect(accept(backupId)).rejects.toMatchObject({ statusCode });
    expect(mockDb.configBaseline).toEqual([]);
  });

  test('refuses the backup that is the baseline already, and a simultaneous acceptance', async () => {
    await accept('b1');
    await expect(accept('b1')).rejects.toMatchObject({ statusCode: 409 });
    mockPrisma.$transaction.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    await expect(accept('b2')).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('just set') });
  });

  test('in bulk, what cannot be approved is skipped with the reason', async () => {
    mockDb.device.push({ id: 'd2', name: 'SW2', type: 'switch' });
    addBackup('c1', daysAgo(1), { cli: cli('X') }, { deviceId: 'd2', deviceName: 'SW2' });
    const result = await drift.acceptMany({ backupIds: ['b2', 'b1', 'c1', 'gone', 'b2'], user: USER });
    expect(result.accepted.map((a) => a.deviceName).sort()).toEqual(['SW1', 'SW2']);
    expect(result.skipped).toEqual(expect.arrayContaining([
      { backupId: 'b1', deviceId: 'd1', deviceName: 'SW1', reason: expect.stringContaining('Another backup') },
      { backupId: 'gone', deviceId: null, deviceName: null, reason: 'Backup not found' },
    ]));
    expect(result.skipped).toHaveLength(2);
  });

  test('removing keeps the history, drops the result and clears the alert', async () => {
    await accept('b1');
    alertService.clear.mockClear();
    await drift.remove({ deviceId: 'd1', user: USER });
    expect(mockDb.configBaseline[0].replacedAt).toBeInstanceOf(Date);
    expect(mockDb.configDriftState).toEqual([]);
    expect(alertService.clear).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'config-baseline.removed' }));
    await expect(drift.remove({ deviceId: 'd1', user: USER })).rejects.toMatchObject({ statusCode: 404 });
  });

  test('only the current baseline is protected', async () => {
    await accept('b1');
    await accept('b2');
    expect([...await drift.baselineBackupIds(['d1'])]).toEqual(['b2']);
  });

  describe('a device merge', () => {
    const row = (id, deviceId, acceptedAt, replacedAt = null) => ({ id, deviceId, acceptedAt, replacedAt });
    const current = () => mockDb.configBaseline.filter((b) => !b.replacedAt).map((b) => b.id);

    test("keeps the kept device's baseline, though another is newer", async () => {
      mockDb.configBaseline = [row('t', 'kept', daysAgo(9)), row('s', 'gone', daysAgo(1)), row('h', 'gone', daysAgo(8), daysAgo(1))];
      await drift.mergeDevices(mockPrisma, ['gone'], 'kept');
      expect(current()).toEqual(['t']);
      expect(mockDb.configBaseline.every((b) => b.deviceId === 'kept')).toBe(true);
    });

    test('without one, takes the newest of the others', async () => {
      mockDb.configBaseline = [row('a', 'x', daysAgo(5)), row('b', 'y', daysAgo(2))];
      await drift.mergeDevices(mockPrisma, ['x', 'y'], 'kept');
      expect(current()).toEqual(['b']);
    });
  });
});

describe('reading', () => {
  beforeEach(() => addBackup('b1', daysAgo(9), { cli: cli('Printer') }));

  test('says why a state is unknown, and keeps naming an old result', async () => {
    mockDb.device.push(
      { id: 'd2', name: 'New', type: 'switch', vendor: 'aruba', platform: 'aos-cx', managementMode: 'direct', ipAddress: '192.0.2.2', apiCredentialId: null },
      { id: 'd3', name: 'AP', type: 'access_point', vendor: 'juniper', platform: 'mist', managementMode: 'cloud', cloudIntegration: { provider: 'juniper_mist' } },
    );
    let list = await drift.list();
    expect(list.devices.map((d) => [d.device.name, d.state, d.reason])).toEqual([['SW1', 'no-baseline', null], ['New', 'no-baseline', 'no-backup']]);
    expect(list.devices[1].obstacle).toBe('No credential linked');
    expect(list).toMatchObject({ leftOut: 1, counts: { 'no-baseline': 2, unknown: 0, matches: 0, drifted: 0 } });

    await accept('b1');
    list = await drift.list();
    expect(list.devices[0]).toMatchObject({ state: 'unknown', reason: 'old', last: { state: 'matches', backupId: 'b1' } });

    addBackup('b2', daysAgo(1), { cli: cli('Printer') });
    await drift.evaluate('d1');
    expect((await drift.list()).devices[0]).toMatchObject({ state: 'matches', reason: null, baseline: { acceptedByName: 'Ana' }, newestBackup: { id: 'b2' } });
  });

  test('a result for a baseline since replaced counts for nothing', async () => {
    await accept('b1');
    mockDb.configDriftState[0].baselineId = 'another';
    expect(await drift.get('d1')).toMatchObject({ applicable: true, state: 'unknown', reason: 'not-compared', last: null, history: [{ backupId: 'b1' }] });
  });

  test('a watched device, and a missing one', async () => {
    mockDb.device.push({ id: 'w1', name: 'Pi', type: 'endpoint' });
    expect(await drift.get('w1')).toEqual({ applicable: false });
    await expect(drift.get('nope')).rejects.toMatchObject({ statusCode: 404 });
  });

  test('the diff leaves out the lines that do not count', async () => {
    await accept('b1');
    addBackup('b2', daysAgo(1), { cli: cli('Camera', 'FL.10.16.1060') });
    await drift.evaluate('d1');
    const diff = await drift.diff('d1');
    expect(diff).toMatchObject({ kind: 'cli', identical: false, additions: 1, deletions: 1, tooLarge: false, from: { id: 'b1' }, to: { id: 'b2' } });
    expect(diff.patch).toContain('+    description Camera');
    expect(diff.patch).not.toContain('!Version');
  });

  test('the diff says why there is none', async () => {
    await expect(drift.diff('d1')).rejects.toMatchObject({ statusCode: 404 });
    await accept('b1');
    addBackup('b2', daysAgo(1), { cli: cli('Camera') });
    await drift.evaluate('d1');
    mockDb.configBackup = mockDb.configBackup.filter((b) => b.id !== 'b2');
    await expect(drift.diff('d1')).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('no longer kept') });
  });
});
