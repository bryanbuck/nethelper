/**
 * Cloud integrations act system-wide (sync, status refresh, event streams),
 * so every admin manages all of them. They used to be filtered by the admin
 * who created them: a second admin saw an empty list and could not edit,
 * test, or delete an integration that was driving the whole system.
 */
const rows = [{
  id: 'mist-1', provider: 'juniper_mist', name: 'My Mist', userId: 'admin-a', isActive: true,
  baseUrl: 'https://api.ac2.mist.com', credentials: {}, _count: { devices: 2 },
}];
const matches = (row, where = {}) => Object.entries(where).every(([k, v]) => row[k] === v);
const mockPrisma = {
  cloudStatusCheck: {
    deleteMany: jest.fn(async () => ({ count: 0 })),
    findMany: jest.fn(async () => [{
      integrationId: 'mist-1', checkedAt: null, syncedAt: new Date('2026-12-01T15:35:00Z'), syncStatus: 'failed',
      syncError: 'Rate limit exceeded', syncDevices: 13, syncSucceededAt: new Date('2026-12-01T14:35:00Z'),
    }]),
  },
  cloudIntegration: {
    findMany: jest.fn(async ({ where } = {}) => rows.filter((r) => matches(r, where))),
    findFirst: jest.fn(async ({ where } = {}) => rows.find((r) => matches(r, where)) || null),
    update: jest.fn(async ({ where, data }) => ({ ...rows.find((r) => matches(r, where)), ...data })),
    delete: jest.fn(async ({ where }) => rows.find((r) => matches(r, where))),
  },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/cloud-providers/cloud-provider-factory', () => ({
  forIntegration: jest.fn(async () => ({ testConnection: async () => ({ success: true, message: 'ok' }) })),
  invalidate: jest.fn(),
}));
jest.mock('../../src/services/alert.service', () => ({ clear: jest.fn() }));
const mockRelease = jest.fn(async () => 2);
jest.mock('../../src/services/device.service', () => ({ releaseIntegrationDevices: (...args) => mockRelease(...args) }));

const settingsService = require('../../src/services/settings.service');
const alertService = require('../../src/services/alert.service');

test('every admin sees an integration another admin created', async () => {
  const list = await settingsService.getCloudIntegrations();
  expect(list.map((i) => i.id)).toEqual(['mist-1']);
  expect(mockPrisma.cloudIntegration.findMany.mock.calls[0][0].where).toBeUndefined();
});

test('the list carries each integration\'s last sync', async () => {
  const [mist] = await settingsService.getCloudIntegrations();
  expect(mist.lastSync).toEqual({
    at: new Date('2026-12-01T15:35:00Z'), status: 'failed', error: 'Rate limit exceeded', devices: 13, succeededAt: new Date('2026-12-01T14:35:00Z'),
  });
  expect(mist.statusCheckedAt).toBeNull();
  expect(mist.credentials).toBeDefined();
});

test('testing an integration finds it by id alone', async () => {
  const result = await settingsService.testCloudIntegration('mist-1');
  expect(result.success).toBe(true);
  expect(mockPrisma.cloudIntegration.findFirst.mock.calls[0][0].where).toEqual({ id: 'mist-1' });
});

describe('an integration that stops syncing resolves its sync.failed alert', () => {
  beforeEach(() => alertService.clear.mockClear());

  test('deactivating clears it; an edit that keeps it active does not', async () => {
    await settingsService.updateCloudIntegration('mist-1', { name: 'Renamed', isActive: true });
    expect(alertService.clear).not.toHaveBeenCalled();

    await settingsService.updateCloudIntegration('mist-1', { isActive: false });
    expect(alertService.clear).toHaveBeenCalledWith('sync.failed', { subjectKey: 'mist-1' });
  });

  test('deleting clears it', async () => {
    await settingsService.deleteCloudIntegration('mist-1');
    expect(alertService.clear).toHaveBeenCalledWith('sync.failed', { subjectKey: 'mist-1' });
  });

  test('deleting releases its devices first; deactivating leaves them alone', async () => {
    mockRelease.mockClear();
    mockPrisma.cloudIntegration.delete.mockClear();
    await settingsService.updateCloudIntegration('mist-1', { isActive: false });
    expect(mockRelease).not.toHaveBeenCalled();

    expect(await settingsService.deleteCloudIntegration('mist-1')).toEqual({ released: 2 });
    expect(mockRelease).toHaveBeenCalledWith(expect.objectContaining({ id: 'mist-1' }));
    expect(mockRelease.mock.invocationCallOrder[0]).toBeLessThan(mockPrisma.cloudIntegration.delete.mock.invocationCallOrder[0]);
  });
});

describe('normalizeBaseUrl', () => {
  test('trims whitespace and trailing slashes, keeps the path', () => {
    expect(settingsService.normalizeBaseUrl(' https://central.example.com/api/// ')).toBe('https://central.example.com/api');
    expect(settingsService.normalizeBaseUrl('https://api.mist.com')).toBe('https://api.mist.com');
  });

  test('refuses a non-http(s) URL', () => {
    expect(() => settingsService.normalizeBaseUrl('ftp://host/')).toThrow('not an http(s) URL');
  });

  test('a long run of slashes is handled in linear time', () => {
    const started = Date.now();
    expect(() => settingsService.normalizeBaseUrl(`${'/'.repeat(1_000_000)}x`)).toThrow('not an http(s) URL');
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('stored secrets stay with their server', () => {
  const encryption = require('../../src/utils/encryption');
  let saved;
  beforeEach(() => {
    saved = rows[0].credentials;
    rows[0].credentials = { apiToken: encryption.encrypt('tok'), orgId: 'org-1' };
    mockPrisma.cloudIntegration.update.mockClear();
  });
  afterEach(() => { rows[0].credentials = saved; });

  test('a base URL on another host needs the secret typed again', async () => {
    await expect(settingsService.updateCloudIntegration('mist-1', { baseUrl: 'https://attacker.example' }))
      .rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/another server, so enter API Token again/i) });
    await expect(settingsService.updateCloudIntegration('mist-1', { baseUrl: 'https://api.eu.mist.com', credentials: { apiToken: '' } }))
      .rejects.toThrow(/another server/);
    expect(mockPrisma.cloudIntegration.update).not.toHaveBeenCalled();
  });

  test('the same host keeps it; a typed secret goes with a new host', async () => {
    await settingsService.updateCloudIntegration('mist-1', { baseUrl: 'https://API.ac2.mist.com/', credentials: { apiToken: '' } });
    expect(mockPrisma.cloudIntegration.update.mock.calls.at(-1)[0].data.credentials.apiToken).toBe(rows[0].credentials.apiToken);
    await settingsService.updateCloudIntegration('mist-1', { baseUrl: 'https://api.eu.mist.com', credentials: { apiToken: 'new' } });
    const data = mockPrisma.cloudIntegration.update.mock.calls.at(-1)[0].data;
    expect(encryption.decrypt(data.credentials.apiToken)).toBe('new');
    expect(data.credentials.orgId).toBe('org-1');
  });
});
