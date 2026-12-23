/**
 * Cloud sync upsert (device.service.upsertCloudDevice) for a row that already
 * exists: what a sync may overwrite and what it must keep. Plus the
 * provider factory's fallback for a cloud row with no integration and the
 * base provider's honest defaults.
 */
const mockPrisma = {
  device: {
    findUnique: jest.fn(), findMany: jest.fn(async () => []), update: jest.fn(), create: jest.fn(), updateMany: jest.fn(),
  },
  cloudIntegration: { findUnique: jest.fn(), findMany: jest.fn() },
  cloudStatusCheck: { upsert: jest.fn(async () => ({})) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/alert.service', () => ({ raise: jest.fn(), clear: jest.fn(), clearExcept: jest.fn() }));
jest.mock('../../src/services/device-events.service', () => ({ recordStateIfChanged: jest.fn(async () => true) }));

const deviceService = require('../../src/services/device.service');
const alertService = require('../../src/services/alert.service');
const CloudProviderFactory = require('../../src/services/cloud-providers/cloud-provider-factory');
const { ENV_ARUBA_INTEGRATION_ID } = CloudProviderFactory;
const BaseCloudProvider = require('../../src/services/cloud-providers/base-cloud-provider');
const deviceEvents = require('../../src/services/device-events.service');

const mistSwitch = {
  serial: 'SN2', name: 'JNEX-01', type: 'switch', vendor: 'juniper', platform: 'junos', model: 'EX4000-12MP',
  macAddress: '4c4ab4004080', ipAddress: null, firmwareVersion: null, status: 'offline', site: 'Primary Site',
  lastSeen: null, cloudConnectionStatus: 'not_reachable',
  metadata: { mistId: 'm-2', siteId: 's-1', siteName: 'Primary Site', hostname: 'JNEX-01' },
};

const existing = (over = {}) => ({
  id: 'd1', name: 'JNEX-01', serial: 'SN2', ipAddress: '172.16.10.102', firmwareVersion: '24.4R2.25',
  metadata: { sshProfile: 'junos', mistId: 'm-2', configStatus: 'NO_CHANGE' },
  cloudManaged: null, cloudManagedSource: null, ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.device.update.mockImplementation(async ({ where, data }) => ({ id: where.id, ...data }));
});

describe('upsertCloudDevice on an existing row', () => {
  test('keeps a known IP and firmware when the cloud sent none', async () => {
    mockPrisma.device.findUnique.mockResolvedValue(existing());

    await expect(deviceService.upsertCloudDevice(mistSwitch, 'int-mist')).resolves.toBe('updated');
    const { data } = mockPrisma.device.update.mock.calls[0][0];

    expect(data).not.toHaveProperty('ipAddress');
    expect(data).not.toHaveProperty('firmwareVersion');
    expect(data).toMatchObject({ location: 'Primary Site', cloudStatus: 'offline', cloudIntegrationId: 'int-mist' });
  });

  test('merges metadata, so keys another writer set survive', async () => {
    mockPrisma.device.findUnique.mockResolvedValue(existing());

    await deviceService.upsertCloudDevice(mistSwitch, 'int-mist');
    const { data } = mockPrisma.device.update.mock.calls[0][0];

    expect(data.metadata).toEqual({
      sshProfile: 'junos', configStatus: 'NO_CHANGE', mistId: 'm-2', siteId: 's-1', siteName: 'Primary Site', hostname: 'JNEX-01',
    });
  });

  test('writes cloud ownership a provider reports', async () => {
    mockPrisma.device.findUnique.mockResolvedValue(existing({ serial: 'SN1' }));

    await deviceService.upsertCloudDevice(
      { ...mistSwitch, serial: 'SN1', type: 'access_point', platform: null, cloudManaged: true, cloudManagedSource: 'cloud-inventory' },
      'int-mist'
    );
    const { data } = mockPrisma.device.update.mock.calls[0][0];

    expect(data).toMatchObject({ cloudManaged: true, cloudManagedSource: 'cloud-inventory', cloudConnectionStatus: 'not_reachable' });
    expect(data.cloudManagedCheckedAt).toBeInstanceOf(Date);
  });

  test("never overwrites the switch's own answer (the AOS-CX Central probe)", async () => {
    mockPrisma.device.findUnique.mockResolvedValue(existing({
      cloudManaged: false, cloudManagedSource: 'switch-rest', cloudConnectionStatus: 'connected',
    }));

    await deviceService.upsertCloudDevice({ ...mistSwitch, cloudManaged: true }, 'int-1');
    const { data } = mockPrisma.device.update.mock.calls[0][0];

    expect(data).not.toHaveProperty('cloudManaged');
    expect(data).not.toHaveProperty('cloudConnectionStatus');
  });

  test('a switch whose ownership the cloud did not report keeps the stored value', async () => {
    mockPrisma.device.findUnique.mockResolvedValue(existing({ cloudManaged: true, cloudManagedSource: 'cloud-config' }));

    await deviceService.upsertCloudDevice(mistSwitch, 'int-mist');
    const { data } = mockPrisma.device.update.mock.calls[0][0];

    expect(data).not.toHaveProperty('cloudManaged');
    expect(data.cloudConnectionStatus).toBe('not_reachable');
  });
});

describe('CloudProviderFactory.forDevice without an integration id', () => {
  const legacy = (vendor) => ({ name: 'legacy', vendor, managementMode: 'cloud', cloudIntegrationId: null });
  const mist = { id: 'i-mist', provider: 'juniper_mist', name: 'Mist', baseUrl: 'https://api.mist.com', credentials: { orgId: 'o', apiToken: 'plain' } };

  test("uses the vendor's own cloud when exactly one is active", async () => {
    mockPrisma.cloudIntegration.findMany.mockResolvedValue([mist]);
    jest.spyOn(CloudProviderFactory, 'decryptCredentials').mockReturnValue(mist.credentials);

    const provider = await CloudProviderFactory.forDevice(legacy('juniper'));

    expect(provider.providerType).toBe('juniper_mist');
    expect(mockPrisma.cloudIntegration.findMany.mock.calls[0][0].where.provider).toEqual({ in: ['juniper_mist'] });
  });

  test('refuses to guess between several', async () => {
    mockPrisma.cloudIntegration.findMany.mockResolvedValue([mist, { ...mist, id: 'i-mist-2' }]);

    await expect(CloudProviderFactory.forDevice(legacy('juniper'))).rejects.toThrow(/2 could manage it/);
  });

  test('never falls back to the env Central integration for another vendor', async () => {
    mockPrisma.cloudIntegration.findMany.mockResolvedValue([]);
    const env = jest.spyOn(CloudProviderFactory, 'envArubaIntegration').mockReturnValue({ id: 'env', provider: 'aruba_central' });

    await expect(CloudProviderFactory.forDevice(legacy('juniper'))).rejects.toThrow(/No cloud integration available/);
    expect(env).not.toHaveBeenCalled();
  });
});

describe('syncDevicesFromCloud sync.failed alerts', () => {
  const ok = (id) => ({ id, label: id, listInventory: jest.fn(async () => []) });
  const failing = (id) => ({ id, label: id, listInventory: jest.fn(async () => { throw new Error('Unable to connect'); }) });

  test('a full sync clears its providers\' alerts and resolves the rest as stale', async () => {
    jest.spyOn(CloudProviderFactory, 'activeIntegrations').mockResolvedValue({ providers: [ok('int-central'), failing('int-mist')], skipped: [] });

    await deviceService.syncDevicesFromCloud();

    expect(alertService.clear).toHaveBeenCalledWith('sync.failed', { subjectKey: 'int-central' });
    expect(alertService.raise).toHaveBeenCalledWith('sync.failed', expect.objectContaining({ subjectKey: 'int-mist' }));
    // e.g. env:aruba_central once a real integration exists: never syncs again
    expect(alertService.clearExcept).toHaveBeenCalledWith('sync.failed', ['int-central', 'int-mist']);
  });

  test('an integration that can\'t be loaded raises sync.failed instead of being resolved as gone', async () => {
    jest.spyOn(CloudProviderFactory, 'activeIntegrations').mockResolvedValue({
      providers: [ok('int-central')],
      skipped: [{ id: 'int-mist', name: 'Mist', provider: 'juniper_mist', error: 'Failed to decrypt data' }],
    });

    await deviceService.syncDevicesFromCloud();

    expect(alertService.raise).toHaveBeenCalledWith('sync.failed', expect.objectContaining({
      subjectKey: 'int-mist',
      message: expect.stringMatching(/can't be decrypted.*key:rotate/),
    }));
    expect(alertService.clearExcept).toHaveBeenCalledWith('sync.failed', ['int-central', 'int-mist']);
  });

  test('with every integration unloadable, a full sync alerts on each and fails with the reason', async () => {
    jest.spyOn(CloudProviderFactory, 'activeIntegrations').mockResolvedValue({
      providers: [],
      skipped: [{ id: 'int-x', name: 'Future', provider: 'cisco_meraki', error: 'Cloud provider "cisco_meraki" is not implemented yet' }],
    });

    await expect(deviceService.syncDevicesFromCloud()).rejects.toThrow(/No cloud integration could be loaded: Future/);
    expect(alertService.raise).toHaveBeenCalledWith('sync.failed', expect.objectContaining({ subjectKey: 'int-x' }));
  });

  test('activeIntegrations reports the rows it skipped; activeProviders keeps returning the rest', async () => {
    CloudProviderFactory.activeIntegrations.mockRestore?.(); // spied by the tests above
    mockPrisma.cloudIntegration.findMany.mockResolvedValue([
      { id: 'int-mist', provider: 'juniper_mist', name: 'Mist', baseUrl: 'https://api.mist.com', credentials: {} },
      { id: 'int-x', provider: 'not_a_provider', name: 'Odd', credentials: {} },
    ]);

    const { providers, skipped } = await CloudProviderFactory.activeIntegrations();
    expect(providers.map((p) => p.id)).toEqual(['int-mist']);
    expect(skipped).toEqual([{ id: 'int-x', name: 'Odd', provider: 'not_a_provider', error: expect.stringMatching(/not implemented/) }]);
    expect((await CloudProviderFactory.activeProviders()).map((p) => p.id)).toEqual(['int-mist']);
  });

  test('each integration\'s result is stored for Settings: success with its count, failure keeping the last success', async () => {
    const two = { ...ok('int-central'), listInventory: jest.fn(async () => [{ serial: 'SN9', name: 'AP' }]) };
    mockPrisma.device.findUnique.mockResolvedValue(null);
    mockPrisma.device.findFirst = jest.fn(async () => null);
    mockPrisma.device.create.mockImplementation(async ({ data }) => ({ id: 'new', ...data }));
    jest.spyOn(CloudProviderFactory, 'activeIntegrations').mockResolvedValue({
      providers: [two, failing('int-mist')],
      skipped: [{ id: 'int-x', name: 'Odd', provider: 'not_a_provider', error: 'Cloud provider "x" is not implemented yet' }],
    });

    await deviceService.syncDevicesFromCloud();

    const writes = Object.fromEntries(mockPrisma.cloudStatusCheck.upsert.mock.calls.map(([q]) => [q.where.integrationId, q]));
    expect(writes['int-central'].update).toMatchObject({ syncStatus: 'success', syncError: null, syncDevices: 1, syncSucceededAt: expect.any(Date) });
    expect(writes['int-central'].create).toMatchObject({ integrationId: 'int-central', syncStatus: 'success' });
    expect(writes['int-mist'].update).toEqual({ syncedAt: expect.any(Date), syncStatus: 'failed', syncError: 'Unable to connect' });
    expect(writes['int-x'].update).toMatchObject({ syncStatus: 'failed', syncError: expect.stringMatching(/not implemented/) });
  });

  test('a sync whose result can\'t be stored still finishes', async () => {
    mockPrisma.cloudStatusCheck.upsert.mockRejectedValueOnce(new Error('db down'));
    jest.spyOn(CloudProviderFactory, 'forIntegration').mockResolvedValue(ok('int-central'));
    await expect(deviceService.syncDevicesFromCloud('int-central')).resolves.toMatchObject({ total: 0 });
  });

  test('a single-integration sync leaves the other integrations\' alerts alone', async () => {
    jest.spyOn(CloudProviderFactory, 'forIntegration').mockResolvedValue(ok('int-central'));

    await deviceService.syncDevicesFromCloud('int-central');

    expect(alertService.clear).toHaveBeenCalledWith('sync.failed', { subjectKey: 'int-central' });
    expect(alertService.clearExcept).not.toHaveBeenCalled();
  });
});

test('base provider operations nobody implements are CapabilityErrors, not TypeErrors', async () => {
  const provider = new BaseCloudProvider({ id: 'x', provider: 'juniper_mist', name: 'X', baseUrl: 'https://x', credentials: {} });

  for (const call of [
    () => provider.getDeviceConfiguration('S'),
    () => provider.listNeighbors(),
    () => provider.findByAddress('10.0.0.1'),
  ]) {
    await expect(call()).rejects.toMatchObject({ name: 'CapabilityError' });
  }
});

describe('syncDevicesFromCloud releases devices the cloud no longer lists', () => {
  const inventoryOf = (...serials) => serials.map((serial) => ({ ...mistSwitch, serial, name: serial }));
  const provider = (id, serials, extra = {}) => ({
    id, label: `${id} cloud`, providerType: 'aruba_central', listInventory: jest.fn(async () => inventoryOf(...serials)), ...extra,
  });
  const owned = (id, serial, over = {}) => ({ id, name: `sw-${serial}`, serial, cloudStatus: 'online', cloudManagedSource: 'cloud-inventory', ...over });

  beforeEach(() => {
    mockPrisma.device.findUnique.mockImplementation(async ({ where }) => existing({ id: `row-${where.serial}`, serial: where.serial }));
    mockPrisma.device.updateMany.mockResolvedValue({ count: 1 });
    // Rows the integration owns, asked for by releaseRemovedDevices().
    mockPrisma.device.findMany.mockImplementation(async ({ where } = {}) => (
      where?.managementMode === 'cloud' ? [owned('d1', 'SN1'), owned('d2', 'SN2')] : []
    ));
  });

  test('a device missing from a full inventory becomes direct with its cloud status cleared', async () => {
    jest.spyOn(CloudProviderFactory, 'activeIntegrations').mockResolvedValue({ providers: [provider('int-c', ['SN1'])], skipped: [] });

    const result = await deviceService.syncDevicesFromCloud();

    expect(result.released).toBe(1);
    expect(result.integrations[0].released).toBe(1);
    expect(mockPrisma.device.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { managementMode: 'cloud', cloudIntegrationId: 'int-c' },
    }));
    expect(mockPrisma.device.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.device.updateMany).toHaveBeenCalledWith({
      where: { id: 'd2', managementMode: 'cloud', cloudIntegrationId: 'int-c' },
      data: {
        managementMode: 'direct', cloudIntegrationId: null, cloudStatus: 'offline',
        cloudConnectionStatus: null, cloudManaged: null, cloudManagedSource: null, cloudManagedCheckedAt: null,
      },
    });
    expect(deviceEvents.recordStateIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'd2' }), 'cloud.', 'removed', 'cloud',
      expect.objectContaining({ previous: 'online', integrationName: 'int-c cloud', provider: 'aruba_central' })
    );
    expect(alertService.clear).toHaveBeenCalledWith('device.cloud-offline', { subjectKey: 'd2', deviceId: 'd2' });
    expect(alertService.clear).toHaveBeenCalledWith('device.cloud-config', { subjectKey: 'd2', deviceId: 'd2' });
  });

  test('deleting an integration releases every device it owns', async () => {
    const released = await deviceService.releaseIntegrationDevices({ id: 'int-c', name: 'HQ', provider: 'aruba_central' });

    expect(released).toBe(2);
    expect(mockPrisma.device.updateMany.mock.calls.map(([a]) => a.where.id)).toEqual(['d1', 'd2']);
    expect(mockPrisma.device.updateMany.mock.calls[0][0]).toMatchObject({
      where: { managementMode: 'cloud', cloudIntegrationId: 'int-c' }, data: { managementMode: 'direct', cloudStatus: 'offline' },
    });
    expect(alertService.clear).toHaveBeenCalledWith('device.cloud-offline', { subjectKey: 'd1', deviceId: 'd1' });
    expect(deviceEvents.recordStateIfChanged).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'd1' }), 'cloud.', 'removed', 'cloud',
      expect.objectContaining({ via: 'integration-deleted', integrationName: 'HQ (aruba_central)', provider: 'aruba_central' })
    );
  });

  test("keeps the switch's own answer about its cloud", async () => {
    mockPrisma.device.findMany.mockImplementation(async ({ where } = {}) => (
      where?.managementMode === 'cloud' ? [owned('d2', 'SN2', { cloudManagedSource: 'switch-rest' })] : []
    ));
    jest.spyOn(CloudProviderFactory, 'activeIntegrations').mockResolvedValue({ providers: [provider('int-c', ['SN1'])], skipped: [] });

    await deviceService.syncDevicesFromCloud();

    expect(mockPrisma.device.updateMany.mock.calls[0][0].data).toEqual({ managementMode: 'direct', cloudIntegrationId: null, cloudStatus: 'offline' });
  });

  test('a failed inventory read releases nothing', async () => {
    const failing = provider('int-c', [], { listInventory: jest.fn(async () => { throw new Error('timeout'); }) });
    jest.spyOn(CloudProviderFactory, 'activeIntegrations').mockResolvedValue({ providers: [failing, provider('int-m', ['SN9'])], skipped: [] });
    mockPrisma.device.findMany.mockImplementation(async ({ where } = {}) => (
      where?.cloudIntegrationId === 'int-c' ? [owned('d1', 'SN1')] : []
    ));

    const result = await deviceService.syncDevicesFromCloud();

    expect(result.released).toBe(0);
    expect(mockPrisma.device.updateMany).not.toHaveBeenCalled();
  });

  test('an empty inventory releases nothing', async () => {
    jest.spyOn(CloudProviderFactory, 'activeIntegrations').mockResolvedValue({ providers: [provider('int-c', [])], skipped: [] });

    const result = await deviceService.syncDevicesFromCloud();

    expect(result.released).toBe(0);
    expect(mockPrisma.device.updateMany).not.toHaveBeenCalled();
  });

  test('a device another integration reported in the same sync moved; it is not released', async () => {
    mockPrisma.device.findMany.mockImplementation(async ({ where } = {}) => (
      where?.cloudIntegrationId === 'int-a' ? [owned('d1', 'SN1'), owned('d2', 'SN2')] : []
    ));
    jest.spyOn(CloudProviderFactory, 'activeIntegrations').mockResolvedValue({
      providers: [provider('int-a', ['SN1']), provider('int-b', ['SN2'])], skipped: [],
    });

    const result = await deviceService.syncDevicesFromCloud();

    expect(result.released).toBe(0);
    expect(mockPrisma.device.updateMany).not.toHaveBeenCalled();
  });

  test('a row changed meanwhile is not counted or recorded', async () => {
    mockPrisma.device.updateMany.mockResolvedValue({ count: 0 });
    jest.spyOn(CloudProviderFactory, 'activeIntegrations').mockResolvedValue({ providers: [provider('int-c', ['SN1'])], skipped: [] });

    const result = await deviceService.syncDevicesFromCloud();

    expect(result.released).toBe(0);
    expect(deviceEvents.recordStateIfChanged).not.toHaveBeenCalledWith(expect.anything(), 'cloud.', 'removed', expect.anything(), expect.anything());
  });

  test('the env-var Central fallback checks the rows with no integration id', async () => {
    jest.spyOn(CloudProviderFactory, 'activeIntegrations').mockResolvedValue({
      providers: [provider(ENV_ARUBA_INTEGRATION_ID, ['SN1'])], skipped: [],
    });

    await deviceService.syncDevicesFromCloud();

    expect(mockPrisma.device.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { managementMode: 'cloud', cloudIntegrationId: null },
    }));
  });
});

describe('a device two integrations list is taken from one of them', () => {
  const listing = (status) => ({ ...mistSwitch, serial: 'SN1', name: 'sw1', status });
  const account = (id, ...devices) => ({ id, label: id, providerType: 'aruba_central', listInventory: jest.fn(async () => devices) });
  const down = (id) => ({ ...account(id), listInventory: jest.fn(async () => { throw new Error('timeout'); }) });
  /** Sync these; the device belongs to `owner`. Returns the writes to it as [integration, status]. */
  const sync = async (providers, { owner, active = [], only } = {}) => {
    mockPrisma.device.findUnique.mockResolvedValue(existing({ id: 'd1', serial: 'SN1', cloudStatus: 'online', cloudIntegrationId: owner }));
    mockPrisma.device.findMany.mockImplementation(async ({ where } = {}) => (where?.serial ? [{ serial: 'SN1', cloudIntegrationId: owner }] : []));
    mockPrisma.cloudIntegration.findMany.mockImplementation(async ({ where }) => active.filter((id) => where.id.in.includes(id)).map((id) => ({ id })));
    jest.spyOn(CloudProviderFactory, 'activeIntegrations').mockResolvedValue({ providers, skipped: [] });
    jest.spyOn(CloudProviderFactory, 'forIntegration').mockResolvedValue(providers[0]);
    const result = await deviceService.syncDevicesFromCloud(only);
    return { result, writes: mockPrisma.device.update.mock.calls.map(([{ data }]) => [data.cloudIntegrationId, data.cloudStatus]) };
  };
  const old = account('int-old', listing('offline'));
  const current = account('int-new', listing('online'));

  test.each([['the stale account first', [old, current]], ['the stale account last', [current, old]]])('online wins, %s, with no false offline', async (_name, providers) => {
    const { result, writes } = await sync(providers, { owner: 'int-new' });
    expect(writes).toEqual([['int-new', 'online']]);
    expect(alertService.raise).not.toHaveBeenCalledWith('device.cloud-offline', expect.anything(), expect.anything());
    expect(deviceEvents.recordStateIfChanged).not.toHaveBeenCalled();
    expect(result.integrations.find((i) => i.integrationId === 'int-old')).toMatchObject({ total: 1, updated: 0, elsewhere: 1, released: 0 });
  });

  test('a device that moved goes to the account that sees it online', async () => {
    expect((await sync([old, current], { owner: 'int-old' })).writes).toEqual([['int-new', 'online']]);
  });

  test('offline everywhere is still offline, with its owner, and alerted once', async () => {
    const { writes } = await sync([old, account('int-new', listing('offline'))], { owner: 'int-old' });
    expect(writes).toEqual([['int-old', 'offline']]);
    expect(alertService.raise.mock.calls.filter(([rule]) => rule === 'device.cloud-offline')).toHaveLength(1);
  });

  test("an owner that could not be read, or wasn't asked, keeps its device from a stale listing", async () => {
    expect((await sync([down('int-new'), old], { owner: 'int-new', active: ['int-new'] })).writes).toEqual([]);
    expect((await sync([old], { owner: 'int-new', active: ['int-new'], only: 'int-old' })).writes).toEqual([]);
  });

  test('but an owner that was turned off does not', async () => {
    expect((await sync([old], { owner: 'int-new', active: [] })).writes).toEqual([['int-old', 'offline']]);
  });

  test('and one listing it online takes it over', async () => {
    expect((await sync([down('int-old'), current], { owner: 'int-old', active: ['int-old'] })).writes).toEqual([['int-new', 'online']]);
  });
});
