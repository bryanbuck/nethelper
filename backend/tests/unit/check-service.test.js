/**
 * services/checks/check.service.js: body checks, the status rule, alerts,
 * events, and an edit made while a probe runs.
 */
const mockPrisma = {
  device: { findUnique: jest.fn() },
  serviceCheck: {
    findUnique: jest.fn(),
    findMany: jest.fn(async () => []),
    findFirst: jest.fn(async () => null),
    create: jest.fn(async ({ data }) => ({ id: 'c-new', ...data, device: null })),
    update: jest.fn(async ({ data }) => ({ id: 'c1', ...data })),
    updateMany: jest.fn(async () => ({ count: 1 })),
    delete: jest.fn(async () => ({})),
    groupBy: jest.fn(async () => []),
  },
  checkEvent: { create: jest.fn(async () => ({})), findMany: jest.fn(async () => []) },
};
// NetHelper's own network is up unless a test says otherwise.
jest.mock('../../src/services/own-network.service', () => ({ check: jest.fn(async () => false), recheck: jest.fn(async () => false), isLost: jest.fn(() => false) }));
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const mockAlerts = { raise: jest.fn(async () => null), clear: jest.fn(async () => null) };
jest.mock('../../src/services/alert.service', () => mockAlerts);

const mockSyncDevice = jest.fn(async () => null);
jest.mock('../../src/services/checks/device-status', () => ({ syncDevice: (...args) => mockSyncDevice(...args) }));

const mockProbe = jest.fn();
jest.mock('../../src/services/checks/probes', () => ({
  ...jest.requireActual('../../src/services/checks/probes'),
  runProbe: (...args) => mockProbe(...args),
}));

const { CheckService, Limiter, normalizeParams } = require('../../src/services/checks/check.service');

const DEVICE = {
  id: '11111111-1111-4111-8111-111111111111', name: 'Printer', type: 'endpoint', ipAddress: '10.0.0.40', category: 'printer',
};

function check(over = {}) {
  return {
    id: 'c1',
    name: 'Portal',
    type: 'http',
    deviceId: null,
    device: null,
    host: 'portal.example.test',
    port: 443,
    params: normalizeParams('http', {}),
    intervalSeconds: 60,
    timeoutSeconds: 10,
    failuresToDown: 2,
    enabled: true,
    alertWhenFailing: true,
    alertDelaySeconds: null,
    status: 'up',
    failures: 0,
    lastData: null,
    updatedAt: new Date('2026-12-17T10:00:00Z'),
    ...over,
  };
}

let service;
beforeEach(() => {
  jest.clearAllMocks();
  service = new CheckService({ concurrency: 2 });
  service.emit = jest.fn();
});

describe('normalize', () => {
  test('fills type defaults and the port, drops unknown params', async () => {
    const { data } = await service.normalize({ type: 'dns', name: 'Core DNS', host: '10.0.0.53', params: { name: 'Example.TEST', bogus: 1 } });
    expect(data).toMatchObject({
      type: 'dns', host: '10.0.0.53', port: 53, intervalSeconds: 60, timeoutSeconds: 10, failuresToDown: 2, enabled: true,
    });
    expect(data.params).toEqual({ name: 'example.test', recordType: 'A', expect: '' });
  });

  test('a web check on http defaults to port 80', async () => {
    const { data } = await service.normalize({ type: 'http', name: 'Old UI', host: 'ui.lan', params: { scheme: 'http', path: 'status' } });
    expect(data.port).toBe(80);
    expect(data.params.path).toBe('/status');
  });

  test('no host needs a device; a device lends its address', async () => {
    await expect(service.normalize({ type: 'tcp', name: 'x', port: 22 })).rejects.toThrow(/Give a host/);
    mockPrisma.device.findUnique.mockResolvedValueOnce(DEVICE);
    const { data, device } = await service.normalize({ type: 'tcp', name: 'SSH', port: 22, deviceId: DEVICE.id });
    expect(data).toMatchObject({ deviceId: DEVICE.id, host: null });
    expect(device.ipAddress).toBe('10.0.0.40');
  });

  test.each([
    [{ type: 'tcp', name: 'x', host: '10.0.0.1' }, /Port is required/],
    [{ type: 'smtp', name: 'x', host: 'a' }, /Type must be one of/],
    [{ type: 'tcp', name: '', host: 'a', port: 1 }, /Name is required/],
    [{ type: 'tcp', name: 'x', host: 'bad host!', port: 1 }, /not an IP address or host name/],
    [{ type: 'tcp', name: 'x', host: 'a', port: 70000 }, /Port must be/],
    [{ type: 'tcp', name: 'x', host: 'a', port: 1, intervalSeconds: 45 }, /Interval must be one of/],
    [{ type: 'tcp', name: 'x', host: 'a', port: 1, intervalSeconds: 30, timeoutSeconds: 30 }, /shorter than the interval/],
    [{ type: 'http', name: 'x', host: 'a', params: { expectStatus: '2xx' } }, /Expected status/],
    [{ type: 'http', name: 'x', host: 'a', params: { path: '/a b' } }, /spaces/],
    [{ type: 'dns', name: 'x', host: 'a', params: {} }, /Name to look up is required/],
    [{ type: 'dns', name: 'x', host: 'a', params: { name: 'a.test', recordType: 'ANY' } }, /Record type/],
    [{ type: 'tcp', name: 'line\nbreak', host: 'a', port: 1 }, /control character/],
    [{ type: 'tcp', name: 'x', host: 'a', port: 1, alertDelaySeconds: 42 }, /alertDelaySeconds/],
  ])('%j is refused', async (body, message) => {
    await expect(service.normalize(body)).rejects.toThrow(message);
  });

  test('an unknown device is refused', async () => {
    mockPrisma.device.findUnique.mockResolvedValueOnce(null);
    await expect(service.normalize({ type: 'tcp', name: 'x', port: 1, deviceId: DEVICE.id })).rejects.toThrow(/does not exist/);
  });

  test('on update unspecified fields keep their values; a new type starts from its defaults', async () => {
    const current = check({ type: 'http', port: 8443, params: { ...normalizeParams('http', {}), keyword: 'Hi' } });
    const same = await service.normalize({ name: 'Renamed' }, current);
    expect(same.data).toMatchObject({ name: 'Renamed', port: 8443, params: expect.objectContaining({ keyword: 'Hi' }) });
    const retyped = await service.normalize({ type: 'tls' }, current);
    expect(retyped.data.port).toBe(443);
    expect(retyped.data.params).toEqual(normalizeParams('tls', {}));
  });
});

describe('scope and the device status option', () => {
  test('network gear is refused for now; a watched device is fine', async () => {
    mockPrisma.device.findUnique.mockResolvedValueOnce({ ...DEVICE, type: 'switch' });
    await expect(service.normalize({ type: 'tcp', name: 'SSH', deviceId: DEVICE.id, port: 22 }))
      .rejects.toThrow(/watched devices for now/);
    mockPrisma.device.findUnique.mockResolvedValueOnce(DEVICE);
    await expect(service.normalize({ type: 'tcp', name: 'Web', deviceId: DEVICE.id, port: 80 })).resolves.toBeTruthy();
  });

  test('deciding the status needs a device, and one check per device', async () => {
    await expect(service.normalize({ type: 'tcp', name: 'Alone', host: '10.0.0.9', port: 80, decidesStatus: true }))
      .rejects.toThrow(/watched device can decide/);
    mockPrisma.device.findUnique.mockResolvedValue(DEVICE);
    mockPrisma.serviceCheck.findFirst.mockResolvedValueOnce({ name: 'Web page' });
    const refused = service.normalize({ type: 'tcp', name: 'Raw port', deviceId: DEVICE.id, port: 9100, decidesStatus: true });
    await expect(refused).rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/"Web page" already decides/) });
    // On update, the check itself is not "another" one.
    const { data } = await service.normalize({ decidesStatus: true }, check({ id: 'c7', deviceId: DEVICE.id, host: null, type: 'tcp', port: 9100 }));
    expect(data.decidesStatus).toBe(true);
    expect(mockPrisma.serviceCheck.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { deviceId: DEVICE.id, decidesStatus: true, id: { not: 'c7' } },
    }));
    mockPrisma.device.findUnique.mockReset();
  });

  test('a check whose device was deleted can be paused, and stops claiming to decide a status', async () => {
    const orphan = check({ decidesStatus: true });
    const { data } = await service.normalize({ enabled: false }, orphan);
    expect(data).toMatchObject({ enabled: false, deviceId: null, decidesStatus: false });
    await expect(service.normalize({ decidesStatus: true }, orphan)).rejects.toThrow(/Only a check on a watched device/);
  });

  test('a check whose device became network gear can be edited, not moved to other gear', async () => {
    const attached = check({ deviceId: DEVICE.id, host: null, decidesStatus: true });
    mockPrisma.device.findUnique.mockResolvedValueOnce({ ...DEVICE, type: 'switch' });
    const { data } = await service.normalize({ enabled: false }, attached);
    expect(data).toMatchObject({ enabled: false, deviceId: DEVICE.id });
    mockPrisma.device.findUnique.mockResolvedValueOnce({ ...DEVICE, id: 'other-switch', type: 'switch' });
    await expect(service.normalize({ deviceId: 'other-switch' }, attached)).rejects.toThrow(/watched devices for now/);
  });

  test('a Test run never trips the one-per-device rule', async () => {
    mockPrisma.device.findUnique.mockResolvedValueOnce(DEVICE);
    mockPrisma.serviceCheck.findFirst.mockResolvedValue({ name: 'Other' });
    mockProbe.mockResolvedValueOnce({ outcome: 'up', latencyMs: 3, message: 'open', data: {} });
    await expect(service.test({ type: 'tcp', name: 'T', deviceId: DEVICE.id, port: 80, decidesStatus: true })).resolves.toMatchObject({ outcome: 'up' });
    mockPrisma.serviceCheck.findFirst.mockResolvedValue(null);
  });

  test('a run of a deciding check hands its result to the device; another check does not', async () => {
    const deciding = check({ deviceId: DEVICE.id, device: DEVICE, host: null, decidesStatus: true });
    await service.apply(deciding, { outcome: 'down', latencyMs: null, message: 'refused', data: {} });
    expect(mockSyncDevice).toHaveBeenCalledWith(DEVICE.id, { check: expect.objectContaining({ id: 'c1', decidesStatus: true }) });
    mockSyncDevice.mockClear();
    await service.apply(check({ deviceId: DEVICE.id, device: DEVICE, host: null }), { outcome: 'down', latencyMs: null, message: 'refused', data: {} });
    expect(mockSyncDevice).not.toHaveBeenCalled();
  });

  test('turning the option off, deleting or moving a deciding check re-syncs the devices', async () => {
    mockPrisma.device.findUnique.mockResolvedValue(DEVICE);
    mockPrisma.serviceCheck.findUnique.mockResolvedValueOnce(check({ deviceId: DEVICE.id, host: null, decidesStatus: true }));
    await service.update('c1', { decidesStatus: false });
    expect(mockSyncDevice).toHaveBeenCalledWith(DEVICE.id);
    mockSyncDevice.mockClear();
    mockPrisma.serviceCheck.findUnique.mockResolvedValueOnce(check({ deviceId: DEVICE.id, host: null, decidesStatus: true }));
    await service.remove('c1');
    expect(mockSyncDevice).toHaveBeenCalledWith(DEVICE.id);
    mockSyncDevice.mockClear();
    mockPrisma.serviceCheck.findUnique.mockResolvedValueOnce(check({ deviceId: DEVICE.id, host: 'portal.example.test' }));
    await service.update('c1', { name: 'Renamed' });
    expect(mockSyncDevice).not.toHaveBeenCalled();
    mockPrisma.device.findUnique.mockReset();
  });
});

describe('nextState', () => {
  test.each([
    [{ status: 'up', failures: 0 }, 'down', { status: 'up', failures: 1 }],
    [{ status: 'up', failures: 1 }, 'down', { status: 'down', failures: 2 }],
    [{ status: 'unknown', failures: 0 }, 'down', { status: 'unknown', failures: 1 }],
    [{ status: 'down', failures: 5 }, 'up', { status: 'up', failures: 0 }],
    [{ status: 'up', failures: 1 }, 'degraded', { status: 'degraded', failures: 0 }],
    [{ status: 'up', failures: 0, failuresToDown: 1 }, 'down', { status: 'down', failures: 1 }],
  ])('%j + %s -> %j', (state, outcome, expected) => {
    expect(CheckService.nextState({ failuresToDown: 2, ...state }, outcome)).toEqual(expected);
  });
});

describe('apply', () => {
  test('a change is stored, recorded and logged once; the row is emitted', async () => {
    const row = await service.apply(check({ failures: 1 }), { outcome: 'down', latencyMs: null, message: 'HTTP 502', data: { status: 502 } });
    expect(row.status).toBe('down');
    const update = mockPrisma.serviceCheck.updateMany.mock.calls[0][0];
    expect(update.where).toEqual({ id: 'c1', updatedAt: check().updatedAt, enabled: true });
    expect(update.data).toMatchObject({ status: 'down', failures: 2, lastResult: 'HTTP 502', lastChangedAt: expect.any(Date) });
    expect(mockPrisma.checkEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ checkId: 'c1', status: 'down', previous: 'up', message: 'HTTP 502' }),
    });
  });

  test('no change, no event', async () => {
    await service.apply(check(), { outcome: 'up', latencyMs: 20, message: 'HTTP 200 in 20 ms', data: {} });
    expect(mockPrisma.checkEvent.create).not.toHaveBeenCalled();
    expect(mockPrisma.serviceCheck.updateMany.mock.calls[0][0].data.lastChangedAt).toBeUndefined();
  });

  test('an edit made while the probe ran wins: the result is dropped', async () => {
    mockPrisma.serviceCheck.updateMany.mockResolvedValueOnce({ count: 0 });
    const row = await service.apply(check({ failures: 1 }), { outcome: 'down', message: 'x', data: {} });
    expect(row).toBeNull();
    expect(mockPrisma.checkEvent.create).not.toHaveBeenCalled();
    expect(mockAlerts.raise).not.toHaveBeenCalled();
  });

  test('down raises check.failed with the per-check delay, never bumping repeats', async () => {
    await service.apply(check({ failures: 1, alertDelaySeconds: 300, deviceId: DEVICE.id }), { outcome: 'down', message: 'HTTP 502', data: {} });
    expect(mockAlerts.raise).toHaveBeenCalledWith('check.failed', expect.objectContaining({
      subjectKey: 'check:c1', deviceId: DEVICE.id, title: 'Portal is failing',
    }), { bump: false, settleSeconds: 300 });
  });

  test('alerts off: down raises nothing', async () => {
    await service.apply(check({ failures: 1, alertWhenFailing: false }), { outcome: 'down', message: 'x', data: {} });
    expect(mockAlerts.raise).not.toHaveBeenCalled();
  });

  test('recovering from down clears the alert; a healthy check does not keep clearing', async () => {
    await service.apply(check({ status: 'down', failures: 3 }), { outcome: 'up', message: 'ok', data: {} });
    expect(mockAlerts.clear).toHaveBeenCalledWith('check.failed', { subjectKey: 'check:c1', deviceId: undefined });
    mockAlerts.clear.mockClear();
    await service.apply(check(), { outcome: 'up', message: 'ok', data: {} });
    expect(mockAlerts.clear).not.toHaveBeenCalled();
  });

  test('an expiring certificate raises its own alert, cleared once renewed', async () => {
    const tls = check({ type: 'tls', params: normalizeParams('tls', {}) });
    await service.apply(tls, {
      outcome: 'degraded', message: 'Certificate expires in 9 days', data: { expiring: true, daysLeft: 9, validTo: '2026-12-26T00:00:00.000Z' },
    });
    expect(mockAlerts.raise).toHaveBeenCalledWith('check.cert-expiring', expect.objectContaining({ subjectKey: 'check:c1' }), { bump: false });
    await service.apply({ ...tls, status: 'degraded', lastData: { expiring: true } }, { outcome: 'up', message: 'valid for 300 days', data: { daysLeft: 300 } });
    expect(mockAlerts.clear).toHaveBeenCalledWith('check.cert-expiring', expect.objectContaining({ subjectKey: 'check:c1' }));
  });
});

describe('a certificate alert and runs that read no certificate', () => {
  const tls = (over) => check({ type: 'tls', params: normalizeParams('tls', {}), status: 'degraded', ...over });
  const failed = { outcome: 'down', message: 'connection timed out', data: { address: '192.0.2.5' } };
  const certClears = () => mockAlerts.clear.mock.calls.filter(([rule]) => rule === 'check.cert-expiring');

  test('a failed handshake leaves the alert open', async () => {
    await service.apply(tls({ lastData: { expiring: true, daysLeft: 9 } }), failed);
    expect(certClears()).toEqual([]);
  });

  test('a certificate renewed during the failure clears it on the next good run, once', async () => {
    const renewed = { outcome: 'up', message: 'valid', data: { daysLeft: 300 } };
    const row = await service.apply(tls({ lastData: failed.data }), renewed);
    expect(certClears()).toHaveLength(1);
    await service.apply(row, renewed);
    expect(certClears()).toHaveLength(1);
  });
});

describe('probe target', () => {
  test('host null uses the device address; a detached check says why it cannot run', async () => {
    mockProbe.mockResolvedValue({ outcome: 'up', message: 'ok', data: {} });
    await service.probe(check({ host: null, deviceId: DEVICE.id, device: DEVICE, type: 'tcp', port: 22 }));
    expect(mockProbe.mock.calls[0][0]).toMatchObject({ host: '10.0.0.40', port: 22, timeoutMs: 10000 });
    const detached = await service.probe(check({ host: null, deviceId: null, device: null }));
    expect(detached).toMatchObject({ outcome: 'down', message: expect.stringMatching(/device was deleted/) });
  });
});

describe('sweep', () => {
  test('starts only due checks that are not running, oldest first', async () => {
    const now = Date.parse('2026-12-17T10:10:00Z');
    mockPrisma.serviceCheck.findMany.mockResolvedValueOnce([
      check({ id: 'fresh', lastCheckedAt: new Date(now - 10_000) }),
      check({ id: 'due', lastCheckedAt: new Date(now - 61_000) }),
      check({ id: 'never', lastCheckedAt: null }),
      check({ id: 'busy', lastCheckedAt: null }),
    ]);
    service.running.add('busy');
    const started = [];
    service.schedule = (row) => started.push(row.id);
    const result = await service.sweep(now);
    expect(result).toEqual({ total: 4, started: 2 });
    expect(started).toEqual(['never', 'due']);
  });

  test('execute re-reads the row and skips one turned off meanwhile', async () => {
    mockPrisma.serviceCheck.findUnique.mockResolvedValueOnce(check({ enabled: false }));
    service.running.add('c1');
    expect(await service.execute(check())).toBeNull();
    expect(mockProbe).not.toHaveBeenCalled();
    expect(service.running.has('c1')).toBe(false);
  });

  describe('while NetHelper itself has no network', () => {
    const ownNetwork = require('../../src/services/own-network.service');
    afterEach(() => {
      ownNetwork.isLost.mockReturnValue(false);
      ownNetwork.recheck.mockResolvedValue(false);
    });

    test('no check is started', async () => {
      ownNetwork.isLost.mockReturnValue(true);
      ownNetwork.recheck.mockResolvedValue(true);
      mockPrisma.serviceCheck.findMany.mockResolvedValueOnce([check({ lastCheckedAt: null })]);
      service.schedule = jest.fn();
      expect(await service.sweep()).toEqual({ total: 1, started: 0 });
      expect(service.schedule).not.toHaveBeenCalled();
    });

    test('a failure is not held against the target; a success still counts', async () => {
      ownNetwork.recheck.mockResolvedValue(true);
      const apply = jest.spyOn(service, 'apply').mockResolvedValue('applied');
      mockPrisma.serviceCheck.findUnique.mockResolvedValue(check());
      mockProbe.mockResolvedValueOnce({ outcome: 'down', message: 'No route', data: {} });
      expect(await service.execute(check())).toBeNull();
      expect(apply).not.toHaveBeenCalled();
      mockProbe.mockResolvedValueOnce({ outcome: 'up', message: 'ok', data: {} });
      expect(await service.execute(check())).toBe('applied');
      apply.mockRestore();
    });

    test('running one by hand says why it cannot', async () => {
      ownNetwork.recheck.mockResolvedValue(true);
      mockPrisma.serviceCheck.findUnique.mockResolvedValue(check());
      await expect(service.runNow('c1')).rejects.toMatchObject({ statusCode: 503, message: expect.stringMatching(/no network/) });
    });
  });
});

describe('update', () => {
  test.each([
    ['renaming a check', { name: 'Renamed' }],
    ['saving a masked credential', { params: { authType: 'bearer', authSecret: '***' } }],
  ])('%s preserves the failure and its alert when JSONB keys are reordered', async (_, edit) => {
    const params = normalizeParams('http', { authType: 'bearer', authSecret: 'enc:stored' });
    const current = check({
      params: Object.fromEntries(Object.entries(params).reverse()),
      status: 'down', failures: 3, lastResult: 'HTTP 502', lastCheckedAt: new Date(),
    });
    mockPrisma.serviceCheck.findUnique.mockResolvedValueOnce(current);
    mockPrisma.serviceCheck.update.mockImplementationOnce(async ({ data }) => ({ ...current, ...data }));
    service.schedule = jest.fn();

    const row = await service.update('c1', edit);

    expect(row).toMatchObject({ status: 'down', failures: 3, lastResult: 'HTTP 502', lastCheckedAt: current.lastCheckedAt });
    expect(mockPrisma.serviceCheck.update.mock.calls[0][0].data.params).toEqual(params);
    expect(mockPrisma.checkEvent.create).not.toHaveBeenCalled();
    expect(mockAlerts.clear).not.toHaveBeenCalled();
    expect(service.schedule).not.toHaveBeenCalled();
  });

  test('turning a check off pauses it, records it and clears its alerts', async () => {
    const current = check({ status: 'down', failures: 3 });
    mockPrisma.serviceCheck.findUnique.mockResolvedValueOnce(current);
    mockPrisma.serviceCheck.update.mockImplementationOnce(async ({ data }) => ({ ...current, ...data }));
    const row = await service.update('c1', { enabled: false });
    expect(row.status).toBe('paused');
    expect(mockPrisma.checkEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ status: 'paused', previous: 'down' }) });
    expect(mockAlerts.clear).toHaveBeenCalledWith('check.failed', expect.anything());
  });

  test.each([
    { host: 'portal2.example.test' },
    { params: { path: '/health' } },
  ])('a new target %j starts over from unknown', async (edit) => {
    const current = check({ status: 'down', failures: 3, lastResult: 'HTTP 502' });
    mockPrisma.serviceCheck.findUnique.mockResolvedValueOnce(current);
    mockPrisma.serviceCheck.update.mockImplementationOnce(async ({ data }) => ({ ...current, ...data }));
    service.schedule = jest.fn();
    await service.update('c1', edit);
    expect(mockPrisma.serviceCheck.update.mock.calls[0][0].data).toMatchObject({ status: 'unknown', failures: 0, lastResult: null });
    expect(mockAlerts.clear).toHaveBeenCalledWith('check.failed', expect.anything());
    expect(service.schedule).toHaveBeenCalled();
  });
});

test('Limiter runs at most N at once, in order', async () => {
  const limiter = new Limiter(2);
  let active = 0;
  let peak = 0;
  const order = [];
  const task = (n) => async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    order.push(n);
    active -= 1;
  };
  await Promise.all([1, 2, 3, 4, 5].map((n) => limiter.run(task(n))));
  expect(peak).toBe(2);
  expect(order.sort()).toEqual([1, 2, 3, 4, 5]);
});

describe('bulk', () => {
  test('refuses an unknown action, an empty list and too many ids', async () => {
    await expect(service.bulk(['c1'], 'explode')).rejects.toThrow(/action must be/);
    await expect(service.bulk([], 'pause')).rejects.toThrow(/list of check ids/);
    await expect(service.bulk(Array.from({ length: 501 }, (_, i) => `c${i}`), 'pause')).rejects.toThrow(/At most 500/);
  });

  test('pause goes through update(); a check already off and a missing one are skipped', async () => {
    mockPrisma.serviceCheck.findMany.mockResolvedValueOnce([check({ id: 'c1' }), check({ id: 'c2', enabled: false })]);
    service.update = jest.fn(async () => ({}));
    const out = await service.bulk(['c1', 'c2', 'c9', 'c1'], 'pause');
    expect(service.update).toHaveBeenCalledTimes(1);
    expect(service.update).toHaveBeenCalledWith('c1', { enabled: false });
    expect(out).toEqual({ action: 'pause', done: 1, skipped: [{ id: 'c2', reason: 'No change' }, { id: 'c9', reason: 'Not found' }] });
  });

  test('run schedules the enabled ones without waiting; delete removes each', async () => {
    mockPrisma.serviceCheck.findMany.mockResolvedValueOnce([check({ id: 'c1' }), check({ id: 'c2', enabled: false })]);
    service.schedule = jest.fn();
    expect(await service.bulk(['c1', 'c2'], 'run')).toMatchObject({ done: 1, skipped: [{ id: 'c2', reason: 'Turned off' }] });
    expect(service.schedule).toHaveBeenCalledTimes(1);

    mockPrisma.serviceCheck.findMany.mockResolvedValueOnce([check({ id: 'c1' }), check({ id: 'c2' })]);
    service.remove = jest.fn(async () => ({}));
    expect(await service.bulk(['c1', 'c2'], 'delete')).toMatchObject({ done: 2, skipped: [] });
  });

  test('a refused edit is reported per check, not thrown', async () => {
    mockPrisma.serviceCheck.findMany.mockResolvedValueOnce([check({ id: 'c1', enabled: false })]);
    const { CheckError } = jest.requireActual('../../src/services/checks/check.service');
    service.update = jest.fn(async () => { throw new CheckError('Timeout must be shorter than the interval'); });
    expect(await service.bulk(['c1'], 'resume')).toMatchObject({ done: 0, skipped: [{ id: 'c1', reason: 'Timeout must be shorter than the interval' }] });
  });
});

describe('hourly history', () => {
  const rollup = require('../../src/services/checks/check-rollup.service');
  beforeEach(() => rollup.tallies.clear());

  test('every applied run is tallied; a lost race is not', async () => {
    mockProbe.mockResolvedValue({ outcome: 'degraded', latencyMs: 900, message: 'slow', data: {} });
    await service.apply(check(), { outcome: 'degraded', latencyMs: 900, message: 'slow', data: {} }, new Date('2026-12-21T10:15:00Z'));
    mockPrisma.serviceCheck.updateMany.mockResolvedValueOnce({ count: 0 });
    await service.apply(check(), { outcome: 'down', latencyMs: 10000, message: 'timeout', data: {} }, new Date('2026-12-21T10:20:00Z'));
    const [t] = rollup.pending();
    expect(rollup.pending()).toHaveLength(1);
    expect(t).toMatchObject({ checkId: 'c1', runs: 1, degraded: 1, latencyMin: 900, latencyMax: 900, latencyCount: 1 });
  });
});

describe('checks with a secret', () => {
  const body = (over = {}) => ({
    name: 'NAS', type: 'http', host: 'nas.example.test', port: 443, ...over, params: { authType: 'basic', authUser: 'admin', authSecret: 'pw1', ...over.params },
  });

  test('the secret is stored encrypted and returned as ***', async () => {
    const row = await service.create(body(), { id: 'u1' });
    const stored = mockPrisma.serviceCheck.create.mock.calls[0][0].data.params;
    expect(stored.authSecret).toMatch(/^enc:/);
    expect(row.params.authSecret).toBe('***');
    expect(JSON.stringify(row)).not.toContain('pw1');
  });

  test('a sign-in without its secret, or a bad header name, is refused', async () => {
    await expect(service.normalize(body({ params: { authSecret: '' } }))).rejects.toThrow('Password is required');
    await expect(service.normalize(body({ params: { authType: 'header', authHeader: 'Bad Header', authSecret: 'x' } }))).rejects.toThrow(/not a header name/);
    await expect(service.normalize(body({ params: { authType: 'header', authHeader: 'Host', authSecret: 'x' } }))).rejects.toThrow(/can't be set/);
    await expect(service.normalize({ name: 'R', type: 'radius', host: 'radius.example.test' })).rejects.toThrow('Shared secret is required');
    const { data } = await service.normalize({ name: 'R', type: 'radius', host: 'radius.example.test', params: { secret: 's' } });
    expect(data).toMatchObject({ port: 1812 });
    expect(data.params.secret).toMatch(/^enc:/);
  });

  test('*** keeps the stored secret on an edit; a new host needs it typed again', async () => {
    const { data } = await service.normalize(body());
    const current = check({ ...data, id: 'c1' });
    const kept = await service.normalize(body({ params: { authSecret: '***' } }), current);
    expect(kept.data.params.authSecret).toBe(data.params.authSecret);
    await expect(service.normalize(body({ host: 'elsewhere.example.test', params: { authSecret: '***' } }), current))
      .rejects.toThrow('The check now goes somewhere else: enter the password again');
    // Turning sign-in off drops it
    expect((await service.normalize(body({ params: { authType: 'none', authSecret: '***' } }), current)).data.params.authSecret).toBe('');
  });

  test('an update without params keeps the stored secret, however long its ciphertext', async () => {
    const radius = { name: 'R', type: 'radius', host: 'radius.example.test' };
    for (const input of [{ ...radius, params: { secret: 's'.repeat(128) } }, body({ params: { authType: 'bearer', authSecret: 't'.repeat(4000) } })]) {
      const { data } = await service.normalize(input);
      const kept = await service.normalize({ enabled: false }, check({ ...data, id: 'c1' }));
      expect(kept.data).toMatchObject({ enabled: false, params: data.params });
    }
    // The limit still holds for a typed one, and a ciphertext from a client is not taken.
    await expect(service.normalize({ ...radius, params: { secret: 's'.repeat(129) } })).rejects.toThrow('longer than 128');
    await expect(service.normalize({ ...radius, params: { secret: `enc:${'a'.repeat(300)}` } })).rejects.toThrow('Shared secret is required');
  });

  test('Test on a saved check uses its stored secret for a masked one', async () => {
    const { data } = await service.normalize(body());
    mockPrisma.serviceCheck.findUnique.mockResolvedValueOnce(check({ ...data, id: 'c1' }));
    mockProbe.mockResolvedValueOnce({ outcome: 'up', latencyMs: 5, message: 'HTTP 200', data: {} });
    await service.test({ ...body({ params: { authSecret: '***' } }), id: 'c1' });
    expect(mockProbe.mock.calls.at(-1)[0].params.authSecret).toBe('pw1');
  });
});
