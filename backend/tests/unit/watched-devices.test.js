/**
 * Watched devices (Device.type 'endpoint'): the gate that keeps every
 * transport away from them, the rules of create/update and the list's class
 * filter, their own offline alert, the IP-follows-the-MAC rules and the
 * availability maths. Prisma is mocked.
 */
const mockPrisma = {
  device: {
    findMany: jest.fn(async () => []),
    findFirst: jest.fn(async () => null),
    findUnique: jest.fn(async () => null),
    count: jest.fn(async () => 0),
    create: jest.fn(async ({ data }) => ({ id: 'new', ...data })),
    update: jest.fn(async ({ where, data }) => ({ id: where.id, ...data })),
    updateMany: jest.fn(async () => ({ count: 0 })),
  },
  deviceEvent: {
    findFirst: jest.fn(async () => null),
    findMany: jest.fn(async () => []),
    create: jest.fn(async ({ data }) => ({ id: 'e1', occurredAt: new Date(), ...data })),
  },
  portClient: { findMany: jest.fn(async () => []) },
  portReadState: { findMany: jest.fn(async () => []) },
  portNote: { findFirst: jest.fn(async () => null) },
  discoveredDevice: {
    findUnique: jest.fn(async () => null),
    update: jest.fn(async () => ({})),
  },
};
// NetHelper's own network is up unless a test says otherwise.
jest.mock('../../src/services/own-network.service', () => ({ check: jest.fn(async () => false), recheck: jest.fn(async () => false), isLost: jest.fn(() => false) }));
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/alert.service', () => ({ raise: jest.fn(), clear: jest.fn() }));
jest.mock('../../src/websocket/socket.handler', () => ({ getIO: () => ({ emit: jest.fn() }) }));
jest.mock('../../src/services/live/state-monitor.service', () => ({
  reachabilityChanged: jest.fn(async () => {}), refresh: jest.fn(async () => {}),
}));

const alertService = require('../../src/services/alert.service');
const { resolveTransport, localPollAvailability, imagePollAvailability } = require('../../src/utils/transport-router');
const { detectPlatform, detectVendor, useSshTransport, isNetworkGear } = require('../../src/utils/device-platform');
const deviceService = require('../../src/services/device.service');
const deviceMerge = require('../../src/services/device-merge.service');
const pingMonitor = require('../../src/services/ping-monitor.service');
const watched = require('../../src/services/watched-device.service');
const { availabilityOf, availability, buildSegments } = require('../../src/services/device-history.service');
const { ALERT_RULES } = require('../../src/constants/alert-rules');
const { WATCHED_OFFLINE_RULE, WATCHED_CATEGORIES } = require('../../src/constants/watched-devices');

// The worst case: an old row shape with the aruba default and a model that
// looks like a switch family.
const printer = (over = {}) => ({
  id: 'p1', name: 'Printer', type: 'endpoint', vendor: 'aruba', platform: null, model: 'Lexmark CX725',
  managementMode: 'direct', ipAddress: '10.0.0.50', macAddress: 'aa:bb:cc:00:00:01', apiCredentialId: 'c1', ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  // clearAllMocks keeps implementations: start each test from the defaults
  mockPrisma.device.findMany.mockResolvedValue([]);
  mockPrisma.device.findFirst.mockResolvedValue(null);
  mockPrisma.device.findUnique.mockResolvedValue(null);
  mockPrisma.portClient.findMany.mockResolvedValue([]);
});

// The ping monitor's status changes open a batch window (utils/status-broadcast.js):
// close it, or its timer fires after Jest tears the suite down.
afterEach(() => require('../../src/utils/status-broadcast').reset());

test('changing class re-reads the status its check decided, and only then', async () => {
  const deviceStatus = require('../../src/services/checks/device-status');
  const sync = jest.spyOn(deviceStatus, 'syncDevice').mockResolvedValue(null);
  mockPrisma.device.findUnique.mockResolvedValue({ type: 'endpoint', alertWhenOffline: false, apiCredentialId: null });
  mockPrisma.device.update.mockResolvedValueOnce({ id: 'p1', type: 'switch', checkStatus: 'offline' });
  const device = await deviceService.updateDevice('p1', { type: 'switch' });
  expect(sync).toHaveBeenCalledWith('p1');
  expect(device.checkStatus).toBeNull();
  sync.mockClear();
  mockPrisma.device.update.mockResolvedValueOnce({ id: 'p1', type: 'endpoint' });
  await deviceService.updateDevice('p1', { name: 'Renamed' });
  expect(sync).not.toHaveBeenCalled();
  sync.mockRestore();
});

describe('the gate', () => {
  test('a watched device is not network gear, and has no platform whatever its model says', () => {
    expect(isNetworkGear(printer())).toBe(false);
    expect(isNetworkGear({ type: 'other' })).toBe(true);
    expect(detectPlatform(printer())).toBe('unknown');
    expect(detectPlatform(printer({ model: 'HL-L2540' }))).toBe('unknown');
    // The same model on network gear still takes the legacy guess
    expect(detectPlatform(printer({ type: 'switch' }))).toBe('aos-cx');
    expect(detectVendor(printer())).toBe('other');
    expect(useSshTransport(printer())).toBe(false);
  });

  test('no transport reaches it for any operation, even with a stale platform or cloud mode', () => {
    for (const op of ['config', 'test', 'poll', 'live', 'topology', 'clients']) {
      expect(resolveTransport(printer(), op)).toEqual([]);
      expect(resolveTransport(printer({ platform: 'aos-cx', vendor: 'aruba', managementMode: 'cloud' }), op)).toEqual([]);
    }
  });

  test('polls say unsupported, not "link a credential"', () => {
    expect(localPollAvailability(printer())).toEqual({ available: false, reason: 'unsupported' });
    expect(imagePollAvailability(printer())).toEqual({ available: false, reason: 'unsupported' });
  });

  test('bulk credential assignment skips it', () => {
    const { usesDeviceCredential } = require('../../src/services/device-credential.service');
    if (usesDeviceCredential) expect(usesDeviceCredential(printer())).toBe(false);
  });

  test('a shared IP alone does not make a watched device a duplicate; a shared MAC does', () => {
    const sw = { id: 's1', name: 'sw', type: 'switch', serial: 'SN1', ipAddress: '10.0.0.50', macAddress: '00:11:22:33:44:55' };
    expect(deviceMerge.groupDuplicates([sw, printer()])).toEqual([]);
    const twin = { ...sw, id: 's2', serial: null, macAddress: printer().macAddress, ipAddress: '10.0.0.9' };
    expect(deviceMerge.groupDuplicates([twin, printer()]).map((g) => g.reason)).toEqual(['mac']);
  });
});

describe('create, update and list', () => {
  test('a new watched device is forced to ping-only columns', async () => {
    await deviceService.createDevice({
      name: 'Printer', type: 'endpoint', vendor: 'aruba', platform: 'aos-cx', model: 'Lexmark CX725', serial: 'X',
      ipAddress: '10.0.0.50', apiCredentialId: 'c1', managementMode: 'cloud', cloudIntegrationId: 'i1', category: 'printer',
    });
    const { data } = mockPrisma.device.create.mock.calls[0][0];
    expect(data).toMatchObject({
      type: 'endpoint', vendor: 'other', platform: null, managementMode: 'direct', cloudIntegrationId: null,
      apiCredentialId: null, serial: null, category: 'printer', alertWhenOffline: false,
    });
  });

  test('an unknown category becomes other, and network gear never gets watched columns', async () => {
    await deviceService.createDevice({ name: 'x', type: 'endpoint', ipAddress: '10.0.0.1', category: 'toaster' });
    expect(mockPrisma.device.create.mock.calls[0][0].data.category).toBe('other');
    expect(WATCHED_CATEGORIES).toContain('other');

    await deviceService.createDevice({ name: 'sw', type: 'switch', ipAddress: '10.0.0.2', category: 'printer', alertWhenOffline: true });
    const { data } = mockPrisma.device.create.mock.calls[1][0];
    expect(data.category).toBeUndefined();
    expect(data.alertWhenOffline).toBeUndefined();
  });

  test('an edit cannot give a watched device a platform or a credential', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({ type: 'endpoint', alertWhenOffline: false, apiCredentialId: null });
    await deviceService.updateDevice('p1', { platform: 'aos-cx', vendor: 'aruba', apiCredentialId: 'c1', name: 'P' });
    expect(mockPrisma.device.update.mock.calls[0][0].data).toMatchObject({ vendor: 'other', platform: null, apiCredentialId: null, name: 'P' });
  });

  test('turning a cloud switch into a watched device drops what sync and the live monitor key on', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({ type: 'switch', alertWhenOffline: false, apiCredentialId: 'c1' });
    await deviceService.updateDevice('s1', { type: 'endpoint' });
    expect(mockPrisma.device.update.mock.calls[0][0].data).toMatchObject({
      type: 'endpoint', serial: null, liveMonitoring: false, managementMode: 'direct', cloudIntegrationId: null,
      apiCredentialId: null, apiTestStatus: null, apiLastTested: null, category: 'other',
    });
  });

  test('cloud sync never adopts a watched device by MAC', async () => {
    await deviceService.findAdoptableDevice('aa:bb:cc:00:00:01');
    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toMatchObject({ serial: null, type: { not: 'endpoint' } });
  });

  test('turning offline alerts off resolves the open alert', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({ type: 'endpoint', alertWhenOffline: true, apiCredentialId: null });
    mockPrisma.device.update.mockResolvedValueOnce({ id: 'p1', type: 'endpoint', alertWhenOffline: false });
    await deviceService.updateDevice('p1', { alertWhenOffline: false });
    expect(alertService.clear).toHaveBeenCalledWith(WATCHED_OFFLINE_RULE, { subjectKey: 'p1', deviceId: 'p1' });
  });

  test('the class filter keeps one class, and a type filter cannot widen it', async () => {
    await deviceService.getDevices({ class: 'network' }, { sortBy: 'name' });
    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({ AND: [{ type: { not: 'endpoint' } }] });
    await deviceService.getDevices({ class: 'network', type: 'endpoint' }, { sortBy: 'name' });
    expect(mockPrisma.device.findMany.mock.calls[1][0].where).toEqual({ AND: [{ type: { not: 'endpoint' } }, { type: { in: ['endpoint'] } }] });
    await deviceService.getDevices({ class: 'watched' }, { sortBy: 'name' });
    expect(mockPrisma.device.findMany.mock.calls[2][0].where).toEqual({ AND: [{ type: 'endpoint' }] });
  });

  test('the summary counts the class asked for', async () => {
    await deviceService.getStatusSummary('network');
    expect(mockPrisma.device.count.mock.calls[0][0]).toEqual({ where: { type: { not: 'endpoint' } } });
    expect(mockPrisma.device.count.mock.calls[1][0].where.AND[0]).toEqual({ type: { not: 'endpoint' } });
  });

  test('bulk offline alerts touch only watched devices that change', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: 'p1' }]);
    expect(await deviceService.setOfflineAlerts(['p1', 's1'], false)).toEqual({ updated: 1 });
    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({ id: { in: ['p1', 's1'] }, type: 'endpoint', OR: [{ alertWhenOffline: true }] });
    expect(alertService.clear).toHaveBeenCalledWith(WATCHED_OFFLINE_RULE, { subjectKey: 'p1', deviceId: 'p1' });
  });

  test('bulk alert delay: only rows with another delay change; setting it alone leaves alerts as they are', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: 'c1' }, { id: 'c2' }]);
    expect(await deviceService.setOfflineAlerts(['c1', 'c2'], undefined, 0)).toEqual({ updated: 2 });
    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({
      id: { in: ['c1', 'c2'] }, type: 'endpoint', OR: [{ alertDelaySeconds: { not: 0 } }, { alertDelaySeconds: null }],
    });
    expect(mockPrisma.device.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['c1', 'c2'] } }, data: { alertDelaySeconds: 0 } });
    expect(alertService.clear).not.toHaveBeenCalled();

    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: 'c1' }]);
    await deviceService.setOfflineAlerts(['c1'], true, null);
    expect(mockPrisma.device.findMany.mock.calls[1][0].where.OR).toEqual([{ alertWhenOffline: false }, { alertDelaySeconds: { not: null } }]);
    expect(mockPrisma.device.updateMany.mock.calls[1][0].data).toEqual({ alertWhenOffline: true, alertDelaySeconds: null });

    expect(await deviceService.setOfflineAlerts(['c1'])).toEqual({ updated: 0 });
  });

  test('bulk category touches only watched devices in another category', async () => {
    mockPrisma.device.updateMany.mockResolvedValueOnce({ count: 2 });
    expect(await deviceService.setWatchedCategory(['p1', 'p2', 's1'], 'printer')).toEqual({ updated: 2 });
    const call = mockPrisma.device.updateMany.mock.calls.at(-1)[0];
    expect(call.where).toEqual({
      id: { in: ['p1', 'p2', 's1'] }, type: 'endpoint', OR: [{ category: { not: 'printer' } }, { category: null }],
    });
    expect(call.data.category).toBe('printer');
  });

  test('network gear never keeps an alert delay', async () => {
    await deviceService.createDevice({ name: 'sw', type: 'switch', ipAddress: '10.0.0.2', alertDelaySeconds: 0 });
    expect(mockPrisma.device.create.mock.calls.at(-1)[0].data.alertDelaySeconds).toBeUndefined();
  });
});

describe('ping turned off (network gear only)', () => {
  const remote = { id: 's9', name: 'Remote switch', type: 'switch', ipAddress: '10.9.0.2', managementMode: 'cloud', cloudStatus: 'online', pingStatus: 'offline', consecutiveFailures: 4, pingEnabled: false };

  test('bulk: only network gear whose setting differs; turning off clears its ping result and alert now', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: 's9' }]).mockResolvedValueOnce([remote]);
    expect(await deviceService.setPingEnabled(['s9', 'p1'], false)).toEqual({ updated: 1 });
    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({ id: { in: ['s9', 'p1'] }, type: { not: 'endpoint' }, pingEnabled: true });
    expect(mockPrisma.device.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['s9'] } }, data: expect.objectContaining({ pingEnabled: false }) });
    expect(mockPrisma.device.update).toHaveBeenCalledWith({ where: { id: 's9' }, data: expect.objectContaining({ pingStatus: null, consecutiveFailures: 0 }) });
    expect(alertService.clear).toHaveBeenCalledWith('device.offline', { subjectKey: 's9', deviceId: 's9' });
  });

  test('bulk: turning on changes the flag only; the next sweep pings', async () => {
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id: 's9' }]);
    expect(await deviceService.setPingEnabled(['s9'], true)).toEqual({ updated: 1 });
    expect(mockPrisma.device.findMany.mock.calls[0][0].where.pingEnabled).toBe(false);
    expect(mockPrisma.device.update).not.toHaveBeenCalled();
    expect(alertService.clear).not.toHaveBeenCalled();
  });

  test('an edit that turns it off clears the device at once; a watched device keeps ping whatever the edit says', async () => {
    mockPrisma.device.findUnique.mockResolvedValueOnce({ type: 'switch', alertWhenOffline: false, pingEnabled: true });
    mockPrisma.device.update.mockResolvedValueOnce({ ...remote });
    await deviceService.updateDevice('s9', { pingEnabled: false });
    expect(mockPrisma.device.update).toHaveBeenLastCalledWith({ where: { id: 's9' }, data: expect.objectContaining({ pingStatus: null }) });

    jest.clearAllMocks();
    mockPrisma.device.findUnique.mockResolvedValueOnce({ type: 'endpoint', alertWhenOffline: false, pingEnabled: true });
    await deviceService.updateDevice('p1', { pingEnabled: false });
    expect(mockPrisma.device.update.mock.calls[0][0].data.pingEnabled).toBe(true);

    await deviceService.createDevice({ name: 'cam', type: 'endpoint', ipAddress: '10.0.0.9', pingEnabled: false });
    expect(mockPrisma.device.create.mock.calls.at(-1)[0].data.pingEnabled).toBeUndefined(); // the column's default, true
    await deviceService.createDevice({ name: 'far', type: 'switch', ipAddress: '10.9.0.3', pingEnabled: false });
    expect(mockPrisma.device.create.mock.calls.at(-1)[0].data.pingEnabled).toBe(false);
  });
});

describe('offline alert', () => {
  const offline = (row) => {
    mockPrisma.device.findUnique.mockResolvedValue({ pingSuccessRate: 50, pingLastSeen: null });
    return pingMonitor.updateDeviceStatus(row.id, row.name, false, null, 5, 'warning', row);
  };

  test('the rule exists, as a warning with a settle time', () => {
    expect(ALERT_RULES[WATCHED_OFFLINE_RULE]).toMatchObject({ severity: 'warning', settleSeconds: 300 });
  });

  test('a watched device with alerts off raises nothing, and never the network rule', async () => {
    await offline(printer({ alertWhenOffline: false }));
    expect(alertService.raise).not.toHaveBeenCalled();
  });

  test('with alerts on it raises its own rule, with its own delay (null = the rule\'s)', async () => {
    await offline(printer({ alertWhenOffline: true }));
    expect(alertService.raise).toHaveBeenCalledTimes(1);
    expect(alertService.raise.mock.calls[0][0]).toBe(WATCHED_OFFLINE_RULE);
    expect(alertService.raise.mock.calls[0][2]).toMatchObject({ settleSeconds: undefined });
    await offline(printer({ alertWhenOffline: true, alertDelaySeconds: 0 }));
    expect(alertService.raise.mock.calls[1][2]).toMatchObject({ settleSeconds: 0 });
  });

  test('network gear still raises device.offline', async () => {
    await offline({ id: 's1', name: 'sw', type: 'switch', managementMode: 'direct' });
    expect(alertService.raise.mock.calls[0][0]).toBe('device.offline');
  });

  test('coming back clears its own rule', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({ pingSuccessRate: 50, pingLastSeen: null });
    await pingMonitor.updateDeviceStatus('p1', 'Printer', true, 3, 5, 'offline', printer());
    expect(alertService.clear).toHaveBeenCalledWith(WATCHED_OFFLINE_RULE, { subjectKey: 'p1', deviceId: 'p1' });
  });
});

describe('the address follows the MAC', () => {
  const mac = 'aa:bb:cc:00:00:01';
  const follow = (ips) => watched.followAddresses(new Map([[mac, new Set(ips)]]), 'port-identity');
  beforeEach(() => {
    mockPrisma.device.findMany.mockResolvedValue([{ id: 'p1', name: 'Printer', macAddress: 'AABB.CC00.0001', ipAddress: '10.0.0.50' }]);
    mockPrisma.device.findFirst.mockResolvedValue(null);
  });

  test('one new IP for the MAC moves the device and records the change', async () => {
    expect(await follow(['10.0.0.77'])).toBe(1);
    expect(mockPrisma.device.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { ipAddress: '10.0.0.77' } });
    expect(mockPrisma.deviceEvent.create.mock.calls[0][0].data).toMatchObject({
      type: 'address.changed', data: { previous: '10.0.0.50', address: '10.0.0.77' }, source: 'port-identity',
    });
  });

  test('the same IP, or several IPs for the MAC, changes nothing', async () => {
    expect(await follow(['10.0.0.50'])).toBe(0);
    expect(await follow(['10.0.0.77', '10.0.0.78'])).toBe(0);
    expect(mockPrisma.device.update).not.toHaveBeenCalled();
  });

  test('one device that fails does not stop the others', async () => {
    const other = 'aa:bb:cc:00:00:02';
    mockPrisma.device.findMany.mockResolvedValue([
      { id: 'gone', name: 'Deleted', macAddress: mac, ipAddress: '10.0.0.50' },
      { id: 'p2', name: 'Camera', macAddress: other, ipAddress: '10.0.0.60' },
    ]);
    mockPrisma.device.update
      .mockRejectedValueOnce(new Error('Record to update not found'))
      .mockResolvedValueOnce({});
    const moved = await watched.followAddresses(new Map([[mac, new Set(['10.0.0.77'])], [other, new Set(['10.0.0.88'])]]), 'port-identity');
    expect(moved).toBe(1);
    expect(mockPrisma.device.update).toHaveBeenLastCalledWith({ where: { id: 'p2' }, data: { ipAddress: '10.0.0.88' } });
  });

  test('an IP another device holds is not taken', async () => {
    mockPrisma.device.findFirst.mockResolvedValue({ id: 's1' });
    expect(await follow(['10.0.0.77'])).toBe(0);
    expect(mockPrisma.device.update).not.toHaveBeenCalled();
  });

  test('only present sightings with an IP are read from Port Identity', async () => {
    mockPrisma.portClient.findMany.mockResolvedValue([{ mac, ip: '10.0.0.77' }]);
    expect(await watched.followFromPortClients()).toBe(1);
    expect(mockPrisma.portClient.findMany.mock.calls[0][0].where).toEqual({ mac: { in: [mac] }, state: 'present', ip: { not: null } });
  });

  test('a database error is swallowed', async () => {
    mockPrisma.device.findMany.mockRejectedValueOnce(new Error('down'));
    expect(await follow(['10.0.0.77'])).toBe(0);
  });

  test("this run's live ARP wins over a stale IP kept on a sighting", async () => {
    // The sighting kept the old address; the router read now says the new one.
    mockPrisma.portClient.findMany.mockResolvedValue([{ mac, ip: '10.0.0.5' }, { mac, ip: '10.0.0.6' }]);
    expect(await watched.followFromPortClients(new Map([[mac, '10.0.0.77']]))).toBe(1);
    expect(mockPrisma.device.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ ipAddress: '10.0.0.77' }) }));
  });
});

describe('a MAC from Port Identity', () => {
  const mac = 'aa:bb:cc:00:00:09';
  const camera = { id: 'c1', name: 'Camera', ipAddress: '10.17.0.11' };

  test('one present MAC on the IP is taken; several, or 0.0.0.0, are not', async () => {
    mockPrisma.portClient.findMany.mockResolvedValue([
      { ip: '10.17.0.11', mac: 'AABB.CC00.0009' },
      { ip: '10.17.0.12', mac: 'aa:bb:cc:00:00:0a' }, { ip: '10.17.0.12', mac: 'aa:bb:cc:00:00:0b' },
    ]);
    const byIp = await watched.macsByIp(['10.17.0.11', '10.17.0.12', '0.0.0.0', null]);
    expect([...byIp]).toEqual([['10.17.0.11', mac]]);
    expect(mockPrisma.portClient.findMany.mock.calls[0][0].where).toEqual({ ip: { in: ['10.17.0.11', '10.17.0.12'] }, state: 'present' });
  });

  test('a watched device without a MAC learns it', async () => {
    mockPrisma.device.findMany.mockResolvedValue([camera]);
    mockPrisma.portClient.findMany.mockResolvedValue([{ ip: camera.ipAddress, mac }]);
    expect(await watched.learnMacs(['c1'])).toBe(1);
    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({
      type: 'endpoint', macAddress: null, ipAddress: { not: null }, id: { in: ['c1'] },
    });
    expect(mockPrisma.device.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { macAddress: mac } });
  });

  test('a MAC another device has is not taken', async () => {
    mockPrisma.device.findMany.mockResolvedValue([camera]);
    mockPrisma.portClient.findMany.mockResolvedValue([{ ip: camera.ipAddress, mac }]);
    mockPrisma.device.findFirst.mockResolvedValue({ id: 'other' });
    expect(await watched.learnMacs()).toBe(0);
    expect(mockPrisma.device.findFirst.mock.calls[0][0].where.macAddress).toEqual({ in: expect.arrayContaining([mac, 'aabbcc000009']), mode: 'insensitive' });
    expect(mockPrisma.device.update).not.toHaveBeenCalled();
  });

  test('creating a watched device without a MAC learns it at once', async () => {
    mockPrisma.device.findMany.mockResolvedValue([{ id: 'new', name: 'Cam', ipAddress: '10.17.0.11' }]);
    mockPrisma.portClient.findMany.mockResolvedValue([{ ip: '10.17.0.11', mac }]);
    mockPrisma.device.findUnique.mockResolvedValue({ id: 'new', macAddress: mac });
    const device = await deviceService.createDevice({ name: 'Cam', type: 'endpoint', ipAddress: '10.17.0.11' });
    expect(device.macAddress).toBe(mac);
  });

  test('never throws', async () => {
    mockPrisma.device.findMany.mockRejectedValueOnce(new Error('db down'));
    expect(await watched.learnMacs()).toBe(0);
  });
});

describe('moves to another port', () => {
  const mac = 'aa:bb:cc:00:00:01';
  const at = (deviceId, name, port, over = {}) => ({
    mac, deviceId, port, vlan: 10, state: 'present', lastSeen: new Date('2026-11-27T10:00:00Z'), device: { id: deviceId, name }, ...over,
  });
  beforeEach(() => {
    mockPrisma.device.findMany.mockResolvedValue([{ id: 'p1', name: 'Pi', macAddress: mac }]);
  });

  test('a device live on another port than before records connection.moved', async () => {
    mockPrisma.portClient.findMany.mockResolvedValueOnce([at('sw1', 'Sw-CoreA', '1/1/10')]);
    const before = await watched.locations();
    mockPrisma.portClient.findMany.mockResolvedValueOnce([
      at('sw1', 'Sw-CoreA', '1/1/10', { state: 'gone', goneAt: new Date('2026-11-27T11:00:00Z') }),
      at('sw2', 'Sw-Studio', '1/1/5', { vlan: 20, lastSeen: new Date('2026-11-27T11:00:00Z') }),
    ]);
    expect(await watched.recordMoves(before)).toBe(1);
    expect(mockPrisma.deviceEvent.create.mock.calls[0][0].data).toMatchObject({
      deviceId: 'p1', type: 'connection.moved', source: 'port-identity',
      data: {
        previous: 'Sw-CoreA 1/1/10',
        from: { switchId: 'sw1', switchName: 'Sw-CoreA', port: '1/1/10', vlan: 10 },
        to: { switchId: 'sw2', switchName: 'Sw-Studio', port: '1/1/5', vlan: 20 },
      },
    });
  });

  test('the same port, a first sighting, or a device no longer live is not a move', async () => {
    mockPrisma.portClient.findMany.mockResolvedValueOnce([at('sw1', 'Sw-CoreA', '1/1/10')]);
    const before = await watched.locations();
    mockPrisma.portClient.findMany.mockResolvedValueOnce([at('sw1', 'Sw-CoreA', '1/1/10')]);
    expect(await watched.recordMoves(before)).toBe(0);
    mockPrisma.portClient.findMany.mockResolvedValueOnce([at('sw2', 'Sw-Studio', '1/1/5', { state: 'gone', goneAt: new Date() })]);
    expect(await watched.recordMoves(before)).toBe(0);
    expect(await watched.recordMoves(new Map())).toBe(0);
    expect(mockPrisma.deviceEvent.create).not.toHaveBeenCalled();
  });

  test('never throws', async () => {
    mockPrisma.device.findMany.mockRejectedValueOnce(new Error('db down'));
    expect(await watched.recordMoves(new Map([['p1', { switchId: 'sw1', port: '1' }]]))).toBe(0);
  });

  test('tells the caller which devices moved', async () => {
    mockPrisma.portClient.findMany.mockResolvedValueOnce([at('sw1', 'Sw-CoreA', '1/1/10')]);
    const before = await watched.locations();
    mockPrisma.portClient.findMany.mockResolvedValueOnce([at('sw2', 'JNEX-01', 'ge-0/0/4', { lastSeen: new Date('2026-11-27T11:00:00Z') })]);
    const moved = new Set();
    await watched.recordMoves(before, moved);
    expect([...moved]).toEqual(['p1']);
  });
});

describe('addressesWanted', () => {
  const mac = 'aa:bb:cc:00:00:01';
  const sighting = (over = {}) => ({
    mac, deviceId: 'sw2', port: 'ge-0/0/4', ip: null, state: 'present', lastSeen: new Date(), device: { id: 'sw2', name: 'JNEX-01' }, ...over,
  });
  const laptop = (over = {}) => ({ id: 'p1', name: 'Yorktown', macAddress: mac, ipAddress: '192.168.20.172', pingStatus: 'offline', ...over });

  test('a device on a read switch with no IP that moved or does not answer', async () => {
    mockPrisma.device.findMany.mockResolvedValue([laptop()]);
    mockPrisma.portClient.findMany.mockResolvedValue([sighting()]);
    expect(await watched.addressesWanted(['sw2'])).toEqual(['Yorktown']);
    mockPrisma.device.findMany.mockResolvedValue([laptop({ pingStatus: 'online' })]);
    expect(await watched.addressesWanted(['sw2'])).toEqual([]);
    expect(await watched.addressesWanted(['sw2'], new Set(['p1']))).toEqual(['Yorktown']);
  });

  test("the device's own address on the sighting that doesn't answer (a stale ARP entry) still counts", async () => {
    mockPrisma.device.findMany.mockResolvedValue([laptop()]);
    mockPrisma.portClient.findMany.mockResolvedValue([sighting({ ip: '192.168.20.172' })]);
    expect(await watched.addressesWanted(['sw2'])).toEqual(['Yorktown']);
    mockPrisma.device.findMany.mockResolvedValue([laptop({ pingStatus: 'online' })]);
    expect(await watched.addressesWanted(['sw2'])).toEqual([]);
  });

  test('not when the sighting has another IP, is gone, or is on a switch not read', async () => {
    mockPrisma.device.findMany.mockResolvedValue([laptop()]);
    mockPrisma.portClient.findMany.mockResolvedValueOnce([sighting({ ip: '172.16.10.101' })]);
    expect(await watched.addressesWanted(['sw2'])).toEqual([]);
    mockPrisma.portClient.findMany.mockResolvedValueOnce([sighting({ state: 'gone', goneAt: new Date() })]);
    expect(await watched.addressesWanted(['sw2'])).toEqual([]);
    mockPrisma.portClient.findMany.mockResolvedValueOnce([sighting()]);
    expect(await watched.addressesWanted(['sw1'])).toEqual([]);
    expect(await watched.addressesWanted([])).toEqual([]);
  });

  test('never throws', async () => {
    mockPrisma.device.findMany.mockRejectedValueOnce(new Error('db down'));
    expect(await watched.addressesWanted(['sw2'])).toEqual([]);
  });
});

describe('connected to', () => {
  const sighting = (over) => ({
    mac: 'aa:bb:cc:00:00:01', deviceId: 's1', device: { id: 's1', name: 'sw-1' }, port: '1/1/5', portLabel: '1/1/5',
    vlan: 20, state: 'present', lastSeen: new Date('2026-11-10T10:00:00Z'), goneAt: null, ...over,
  });

  test('a live sighting beats a newer gone one', () => {
    const gone = sighting({ port: '1/1/9', state: 'gone', goneAt: new Date('2026-11-12T10:00:00Z') });
    expect(watched.bestSighting([gone, sighting()]).port).toBe('1/1/5');
    expect(watched.bestSighting([gone]).port).toBe('1/1/9');
  });

  test('the device page gets the switch, port, PoE and note label', async () => {
    mockPrisma.portClient.findMany.mockResolvedValue([sighting()]);
    mockPrisma.portReadState.findMany.mockResolvedValue([{ readAt: new Date(), portSummary: { '1/1/5': { poe: { state: 'delivering' }, linkUp: true } } }]);
    mockPrisma.portNote.findFirst.mockResolvedValue({ label: 'Front desk', location: null });
    expect(await watched.connectedTo(printer())).toMatchObject({
      deviceId: 's1', deviceName: 'sw-1', port: '1/1/5', vlan: 20, state: 'present', poe: { state: 'delivering' }, noteLabel: 'Front desk',
    });
  });

  test('says whether the port is pinned to this device', async () => {
    mockPrisma.portClient.findMany.mockResolvedValue([sighting()]);
    mockPrisma.portReadState.findMany.mockResolvedValue([]);
    const mac = printer().macAddress;
    mockPrisma.portNote.findFirst.mockResolvedValue({ label: null, location: null, expectedMac: mac.toUpperCase() });
    expect(await watched.connectedTo(printer())).toMatchObject({ pinned: true, expectedMac: mac.toUpperCase() });
    mockPrisma.portNote.findFirst.mockResolvedValue({ label: null, location: null, expectedMac: '00:00:5e:00:53:99' });
    expect(await watched.connectedTo(printer())).toMatchObject({ pinned: false, expectedMac: '00:00:5e:00:53:99' });
    mockPrisma.portNote.findFirst.mockResolvedValue(null);
    expect(await watched.connectedTo(printer())).toMatchObject({ pinned: false, expectedMac: null });
  });

  test('no MAC or no sighting is null', async () => {
    expect(await watched.connectedTo(printer({ macAddress: null }))).toBeNull();
    mockPrisma.portClient.findMany.mockResolvedValue([]);
    expect(await watched.connectedTo(printer())).toBeNull();
  });
});

describe('lastMove', () => {
  test("the newest connection.moved event's from/to, or null", async () => {
    const from = { switchId: 's1', switchName: 'sw-1', port: '1/1/23', vlan: 21 };
    const to = { switchId: 's1', switchName: 'sw-1', port: '1/1/24', vlan: 20 };
    const at = new Date('2026-11-29T22:20:51Z');
    mockPrisma.deviceEvent.findFirst.mockResolvedValueOnce({ occurredAt: at, data: { previous: 'sw-1 1/1/23', from, to } });
    expect(await watched.lastMove({ id: 'p1' })).toEqual({ at, from, to });
    expect(mockPrisma.deviceEvent.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { deviceId: 'p1', type: 'connection.moved' }, orderBy: { occurredAt: 'desc' },
    }));
    expect(await watched.lastMove({ id: 'p1' })).toBeNull();
    mockPrisma.deviceEvent.findFirst.mockResolvedValueOnce({ occurredAt: at, data: { previous: 'x' } });
    expect(await watched.lastMove({ id: 'p1' })).toBeNull();
  });
});

describe('availability', () => {
  const t = (h) => new Date(Date.UTC(2026, 10, 10, h));

  test('uptime is the online share of the known time; unknown time counts for neither', () => {
    const segments = [
      { from: t(0), to: t(4), state: 'unknown' },
      { from: t(4), to: t(13), state: 'online' },
      { from: t(13), to: t(14), state: 'offline' },
    ];
    expect(availabilityOf(segments)).toEqual({ uptimePct: 90, outages: 1, downMs: 3600000, knownMs: 36000000 });
    expect(availabilityOf([{ from: t(0), to: t(4), state: 'unknown' }]).uptimePct).toBeNull();
  });

  test('per window, from one read of the ping events', async () => {
    const now = t(12);
    mockPrisma.deviceEvent.findMany
      .mockResolvedValueOnce([{ deviceId: 'p1', type: 'ping.online', occurredAt: new Date(now - 40 * 86400000) }])
      .mockResolvedValueOnce([
        { deviceId: 'p1', type: 'ping.offline', occurredAt: new Date(now - 6 * 3600000) },
        { deviceId: 'p1', type: 'ping.online', occurredAt: new Date(now - 3 * 3600000) },
      ]);
    const result = (await availability(['p1'], ['24h', '7d'], now)).get('p1');
    expect(result['24h']).toMatchObject({ uptimePct: 87.5, outages: 1 });
    expect(result['7d'].outages).toBe(1);
    expect(result['7d'].uptimePct).toBeGreaterThan(98);
    expect(buildSegments([], null, 'ping.', t(0), t(1))[0].state).toBe('unknown');
  });
});

describe('backups and discovery', () => {
  test('a backup of all devices, or by type, leaves watched devices out; one picked by id is unsupported', async () => {
    const backups = require('../../src/services/config-backup.service');
    await backups.resolveDevices({ mode: 'all' });
    expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({ type: { not: 'endpoint' } });
    await backups.resolveDevices({ mode: 'types', types: ['switch', 'endpoint'] });
    expect(mockPrisma.device.findMany.mock.calls[1][0].where).toEqual({ type: { in: ['switch'] } });

    mockPrisma.device.findUnique.mockResolvedValue(printer());
    await expect(backups.pullConfig({ id: 'p1' })).rejects.toMatchObject({ name: 'CapabilityError' });
  });

  const host = (over = {}) => ({
    id: 'h1', scanId: 'scan1', status: 'new', ipAddress: '10.0.0.60', macAddress: 'aa:bb:cc:00:00:02', hostname: 'lobby-printer',
    vendor: 'Brother Industries', openPorts: [80, 9100], suggestedType: null, existingDeviceId: null, ...over,
  });

  test('a discovered host is watched without a detected type, keeping what the scan saw', async () => {
    const discovery = require('../../src/services/discovery.service');
    mockPrisma.discoveredDevice.findUnique.mockResolvedValue(host());
    const { device } = await discovery.importDevice('h1', { type: 'endpoint', category: 'printer', alertWhenOffline: true }, 'u1');
    expect(device).toMatchObject({
      type: 'endpoint', vendor: 'other', platform: null, name: 'lobby-printer', category: 'printer', alertWhenOffline: true,
      ipAddress: '10.0.0.60', serial: null,
    });
    expect(device.metadata).toMatchObject({ macVendor: 'Brother Industries', hostname: 'lobby-printer', openPorts: [80, 9100] });
    expect(mockPrisma.discoveredDevice.update).toHaveBeenCalledWith({ where: { id: 'h1' }, data: { status: 'imported' } });
  });

  test('a scan fills a routed host\'s missing MAC from Port Identity', async () => {
    const discovery = require('../../src/services/discovery.service');
    mockPrisma.portClient.findMany.mockResolvedValue([{ ip: '10.17.0.11', mac: 'aa:bb:cc:00:00:09' }]);
    const hosts = new Map([
      ['10.17.0.11', { ipAddress: '10.17.0.11' }],
      ['10.0.0.5', { ipAddress: '10.0.0.5', macAddress: '11:22:33:44:55:66' }],
    ]);
    await discovery.enrichFromPortClients(hosts);
    expect(hosts.get('10.17.0.11').macAddress).toBe('aa:bb:cc:00:00:09');
    expect(hosts.get('10.0.0.5').macAddress).toBe('11:22:33:44:55:66');
    expect(mockPrisma.portClient.findMany.mock.calls[0][0].where.ip).toEqual({ in: ['10.17.0.11'] });
  });

  test('bulk watch reports a host already in the inventory instead of failing', async () => {
    const discovery = require('../../src/services/discovery.service');
    mockPrisma.discoveredDevice.findUnique
      .mockResolvedValueOnce(host())
      .mockResolvedValueOnce(host({ id: 'h2', existingDeviceId: 'd9', conflictType: 'ip_conflict' }));
    const result = await discovery.watchDevices(['h1', 'h2'], { category: 'printer' }, 'u1');
    expect(result.watched).toHaveLength(1);
    expect(result.failed).toEqual([{ id: 'h2', error: 'Already in the inventory' }]);
  });

  test('bulk watch says when a host was ignored in the scan, not that it is in the inventory', async () => {
    const discovery = require('../../src/services/discovery.service');
    mockPrisma.discoveredDevice.findUnique.mockResolvedValueOnce(host({ status: 'ignored' }));
    const result = await discovery.watchDevices(['h1'], { category: 'printer' }, 'u1');
    expect(result.failed).toEqual([{ id: 'h1', error: 'Already ignored in this scan' }]);
  });
});

describe('removing a device\'s IP address', () => {
  const row = { id: 'd9', name: 'sw9', type: 'switch', managementMode: 'direct', pingEnabled: true, ipAddress: '10.0.0.9', pingStatus: 'offline', consecutiveFailures: 5 };
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.device.findUnique.mockResolvedValue(row);
    mockPrisma.device.update.mockImplementation(async ({ data }) => ({ ...row, ...data }));
  });
  afterAll(() => require('../../src/utils/status-broadcast').reset());

  test('clears its ping result and offline alert at once', async () => {
    const saved = await deviceService.updateDevice('d9', { ipAddress: null });
    expect(saved).toMatchObject({ ipAddress: null, pingStatus: null, consecutiveFailures: 0 });
    expect(mockPrisma.device.update).toHaveBeenCalledWith({ where: { id: 'd9' }, data: expect.objectContaining({ pingStatus: null }) });
    expect(alertService.clear).toHaveBeenCalledWith('device.offline', { subjectKey: 'd9', deviceId: 'd9' });
  });

  test('another address, or another field, leaves the ping result to the next sweep', async () => {
    await deviceService.updateDevice('d9', { ipAddress: '10.0.0.10' });
    expect(await deviceService.updateDevice('d9', { name: 'renamed' })).toMatchObject({ pingStatus: 'offline' });
    expect(alertService.clear).not.toHaveBeenCalled();
  });
});
