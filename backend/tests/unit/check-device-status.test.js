/**
 * services/checks/device-status.js: a service check that decides its watched
 * device's status (decided 2026-12-20).
 */
const mockPrisma = {
  device: { findUnique: jest.fn(), update: jest.fn(async () => ({})) },
  serviceCheck: { findFirst: jest.fn(async () => null) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
const mockAlerts = { raise: jest.fn(), clear: jest.fn() };
jest.mock('../../src/services/alert.service', () => mockAlerts);
const mockEvents = { recordStateIfChanged: jest.fn(async () => true) };
jest.mock('../../src/services/device-events.service', () => mockEvents);
const mockSend = jest.fn();
jest.mock('../../src/utils/status-broadcast', () => ({ send: (...args) => mockSend(...args) }));

const { syncDevice, deviceStatusFrom } = require('../../src/services/checks/device-status');

const WATCHED = {
  id: 'd1', name: 'Camera', type: 'endpoint', managementMode: 'direct', pingStatus: 'offline', cloudStatus: null, checkStatus: null, alertWhenOffline: true, alertDelaySeconds: 900,
};
const CHECK = {
  id: 'c1', name: 'RTSP', type: 'tcp', deviceId: 'd1', status: 'up', enabled: true, decidesStatus: true, lastResult: 'open',
};

beforeEach(() => jest.clearAllMocks());

test('check statuses map to device statuses; unknown, paused or off decide nothing', () => {
  expect(deviceStatusFrom(CHECK)).toBe('online');
  expect(deviceStatusFrom({ ...CHECK, status: 'degraded' })).toBe('warning');
  expect(deviceStatusFrom({ ...CHECK, status: 'down' })).toBe('offline');
  expect(deviceStatusFrom({ ...CHECK, status: 'unknown' })).toBeNull();
  expect(deviceStatusFrom({ ...CHECK, enabled: false })).toBeNull();
  expect(deviceStatusFrom({ ...CHECK, decidesStatus: false })).toBeNull();
  expect(deviceStatusFrom(null)).toBeNull();
});

test('a device that drops ICMP reads online from its check: written, broadcast, recorded, ping alert cleared', async () => {
  mockPrisma.device.findUnique.mockResolvedValueOnce(WATCHED);
  await expect(syncDevice('d1', { check: CHECK })).resolves.toBe('online');
  expect(mockPrisma.serviceCheck.findFirst).not.toHaveBeenCalled();
  expect(mockPrisma.device.update).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { checkStatus: 'online' } });
  expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'd1', status: 'online', checkStatus: 'online', pingStatus: 'offline' }));
  expect(mockEvents.recordStateIfChanged).toHaveBeenCalledWith({ id: 'd1', name: 'Camera' }, 'check.', 'online', 'check', { checkId: 'c1', checkName: 'RTSP' });
  expect(mockAlerts.clear).toHaveBeenCalledWith('device.watched-offline', { subjectKey: 'd1', deviceId: 'd1' });
});

test('down raises the watched-offline alert with the device delay; repeats do not bump', async () => {
  const down = { ...CHECK, status: 'down', lastResult: 'Connection refused' };
  mockPrisma.device.findUnique.mockResolvedValueOnce({ ...WATCHED, checkStatus: 'online' });
  await syncDevice('d1', { check: down });
  expect(mockAlerts.raise).toHaveBeenCalledWith('device.watched-offline', expect.objectContaining({
    subjectKey: 'd1', title: 'Camera is offline', message: 'Its check "RTSP" (TCP port) is down: Connection refused.',
  }), { bump: true, settleSeconds: 900 });

  mockAlerts.raise.mockClear();
  mockPrisma.device.update.mockClear();
  mockPrisma.device.findUnique.mockResolvedValueOnce({ ...WATCHED, checkStatus: 'offline' });
  await syncDevice('d1', { check: down });
  expect(mockPrisma.device.update).not.toHaveBeenCalled();
  expect(mockEvents.recordStateIfChanged).toHaveBeenCalledTimes(1);
  expect(mockAlerts.raise).toHaveBeenCalledWith('device.watched-offline', expect.anything(), { bump: false, settleSeconds: 900 });
});

test('no offline alert unless the device asks for one', async () => {
  mockPrisma.device.findUnique.mockResolvedValueOnce({ ...WATCHED, alertWhenOffline: false });
  await syncDevice('d1', { check: { ...CHECK, status: 'down' } });
  expect(mockAlerts.raise).not.toHaveBeenCalled();
});

test('when the check stops deciding, ping decides again: check.unknown, alert cleared unless ping is offline too', async () => {
  mockPrisma.device.findUnique.mockResolvedValueOnce({ ...WATCHED, pingStatus: 'online', checkStatus: 'offline' });
  await expect(syncDevice('d1')).resolves.toBeNull();
  expect(mockPrisma.serviceCheck.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { deviceId: 'd1', decidesStatus: true, enabled: true } }));
  expect(mockPrisma.device.update).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { checkStatus: null } });
  expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ status: 'online', checkStatus: null }));
  expect(mockEvents.recordStateIfChanged).toHaveBeenCalledWith(expect.anything(), 'check.', 'unknown', 'check', { released: true });
  expect(mockAlerts.clear).toHaveBeenCalledTimes(1);

  mockAlerts.clear.mockClear();
  mockPrisma.device.findUnique.mockResolvedValueOnce({ ...WATCHED, pingStatus: 'offline', checkStatus: 'offline' });
  await syncDevice('d1');
  expect(mockAlerts.clear).not.toHaveBeenCalled();
});

test('network gear never takes a check status', async () => {
  mockPrisma.device.findUnique.mockResolvedValueOnce({ ...WATCHED, type: 'switch', checkStatus: 'online' });
  await expect(syncDevice('d1', { check: CHECK })).resolves.toBeNull();
  expect(mockPrisma.serviceCheck.findFirst).not.toHaveBeenCalled();
  expect(mockPrisma.device.update).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { checkStatus: null } });
});

test('no device or no id: nothing happens; errors never escape', async () => {
  await expect(syncDevice(null)).resolves.toBeUndefined();
  mockPrisma.device.findUnique.mockResolvedValueOnce(null);
  await expect(syncDevice('gone')).resolves.toBeUndefined();
  mockPrisma.device.findUnique.mockRejectedValueOnce(new Error('db down'));
  await expect(syncDevice('d1')).resolves.toBeUndefined();
});
