/**
 * services/live: the state monitor's lifecycle (holders, push stream,
 * resync, reconnect) and the live view's watcher/polling lifecycle. The
 * device API is a fake; nothing here opens a socket.
 */
const { CapabilityError } = require('../../src/services/cloud-providers/errors');

const mockEvents = [];
const mockDevices = new Map();
const mockPrisma = {
  device: {
    findUnique: jest.fn(async ({ where }) => mockDevices.get(where.id) || null),
    findMany: jest.fn(async () => [...mockDevices.values()].filter((d) => d.liveMonitoring)),
  },
  deviceEvent: {
    create: jest.fn(async ({ data }) => {
      const row = { id: `e${mockEvents.length + 1}`, occurredAt: new Date(), ...data };
      mockEvents.push(row);
      return row;
    }),
    deleteMany: jest.fn(async () => ({ count: 0 })),
  },
};
const mockEmit = jest.fn();

jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/websocket/socket.handler', () => ({
  getIO: () => ({ emit: mockEmit, to: () => ({ emit: mockEmit }) }),
}));
jest.mock('../../src/services/settings.service', () => ({
  getDeviceCredentialsForUse: jest.fn(async () => ({ username: 'u', password: 'p' })),
}));
jest.mock('../../src/services/device-api/device-api-factory', () => ({ createDeviceAPI: jest.fn() }));
const mockAlerts = { raise: jest.fn(), clear: jest.fn(), clearDevice: jest.fn(async () => 0) };
jest.mock('../../src/services/alert.service', () => mockAlerts);

const DeviceAPIFactory = require('../../src/services/device-api/device-api-factory');
const settingsService = require('../../src/services/settings.service');
const { StateMonitorService, unsupportedReason } = require('../../src/services/live/state-monitor.service');

const port = (name, over = {}) => ({
  port: name, description: null, adminUp: true, linkUp: true, speedMbps: 1000, duplex: 'full',
  poe: { status: 'delivering', pdType: 'Type1', pdClass: 'Class2', powerW: 4 }, ...over,
});

function fakeApi(initialPorts) {
  const api = {
    ports: initialPorts,
    handlers: null,
    closed: 0,
    getPortState: jest.fn(async () => api.ports.map((p) => ({ ...p }))),
    openNotificationStream: jest.fn(async (_ports, handlers) => {
      api.handlers = handlers;
      return { close: () => { api.closed += 1; } };
    }),
    getInterfaceCounters: jest.fn(async () => ({ '1/1/1': { rxBytes: 1000, txBytes: 1000, rxPackets: 1, txPackets: 1, errors: 0 } })),
    getPoePower: jest.fn(async () => ({ '1/1/1': 4 })),
    getResourceUtilization: jest.fn(async () => ({ cpu: 7, memory: 25 })),
    logout: jest.fn(async () => {}),
  };
  return api;
}

const cx = (over = {}) => ({
  id: 'd1', name: 'sw1', type: 'switch', vendor: 'aruba', platform: 'aos-cx',
  managementMode: 'direct', ipAddress: '10.0.0.2', apiCredentialId: 'c1', liveMonitoring: true, ...over,
});

const linkFrame = (seq, linkUp) => ({
  updates: [{ port: '1/1/1', operation: 'modified', link: { linkUp, speedMbps: linkUp ? 1000 : null } }],
  sequences: [{ topic: 't-1/1/1', seq }],
});

beforeEach(() => {
  mockEvents.length = 0;
  mockDevices.clear();
});

describe('unsupportedReason', () => {
  test('AOS-CX with an IP can be watched, direct or cloud-managed', () => {
    expect(unsupportedReason(cx())).toBeNull();
    expect(unsupportedReason(cx({ managementMode: 'cloud' }))).toBeNull();
  });

  test('no IP, or a platform without live state, is refused with a reason', () => {
    expect(unsupportedReason(cx({ ipAddress: null }))).toMatch(/IP address/);
    expect(unsupportedReason(cx({ platform: 'aos-s' }))).toMatch(/AOS-S/);
    expect(unsupportedReason(cx({ vendor: 'cisco', platform: 'meraki', managementMode: 'cloud' }))).toMatch(/Meraki/);
  });
});

describe('StateMonitorService', () => {
  let service;
  let api;

  beforeEach(() => {
    service = new StateMonitorService();
    api = fakeApi([port('1/1/1'), port('1/1/2', { linkUp: false, speedMbps: null, poe: null })]);
    DeviceAPIFactory.createDeviceAPI.mockReturnValue(api);
  });

  afterEach(() => service.stop());

  test('first holder connects: snapshot, then a stream over the snapshot ports', async () => {
    const monitor = await service.hold(cx(), 'always');
    expect(monitor.connected).toBe(true);
    expect(api.openNotificationStream).toHaveBeenCalledWith(['1/1/1', '1/1/2'], expect.any(Object));
    expect(service.getSnapshot('d1').ports).toHaveLength(2);
    expect(mockEvents).toHaveLength(0); // a baseline is not a change
  });

  test('notifications become persisted, broadcast events', async () => {
    await service.hold(cx(), 'always');
    await api.handlers.onUpdate({ ...linkFrame(1, true), initial: true });
    await api.handlers.onUpdate(linkFrame(2, false));

    expect(mockEvents.map((e) => [e.type, e.port, e.source])).toEqual([['port.link.down', '1/1/1', 'push']]);
    expect(mockEmit).toHaveBeenCalledWith('device:event', expect.objectContaining({ type: 'port.link.down', deviceName: 'sw1' }));
  });

  test('a resync whose STP read failed (rows without stp) keeps the last STP state', async () => {
    const held = { state: 'blocking', role: 'Alternate', inconsistent: ['Root Guard'], instances: ['mstp,0'] };
    api.ports = [port('1/1/1', { stp: held }), port('1/1/2', { linkUp: false, speedMbps: null, poe: null, stp: null })];
    await service.hold(cx(), 'always');
    api.ports = [port('1/1/1'), port('1/1/2', { linkUp: false, speedMbps: null, poe: null })];
    await api.handlers.onUpdate({ ...linkFrame(1, true), initial: true });
    await api.handlers.onUpdate(linkFrame(3, true)); // gap: resync
    expect(api.getPortState).toHaveBeenCalledTimes(2);
    expect(service.getSnapshot('d1').ports.find((p) => p.port === '1/1/1').stp).toEqual(held);
  });

  test('a skipped sequence number forces a resync, which catches the missed change', async () => {
    await service.hold(cx(), 'always');
    await api.handlers.onUpdate({ ...linkFrame(1, true), initial: true });
    api.ports = [port('1/1/1', { poe: { status: 'searching', pdType: null, pdClass: null, powerW: 0 } }), port('1/1/2', { linkUp: false, speedMbps: null, poe: null })];

    await api.handlers.onUpdate(linkFrame(3, true)); // 2 never arrived

    expect(api.getPortState).toHaveBeenCalledTimes(2);
    expect(mockEvents.map((e) => [e.type, e.source])).toEqual([['port.poe.down', 'resync']]);
  });

  test('ping says offline: the session is read at once, and a dead one is a disconnect', async () => {
    jest.useFakeTimers();
    try {
      await service.hold(cx(), 'always');
      api.getPortState.mockRejectedValueOnce(new Error('timeout of 30000ms exceeded'));

      await service.reachabilityChanged('d1', false);

      expect(api.getPortState).toHaveBeenCalledTimes(2);
      expect(service.getMonitor('d1').connected).toBe(false);
      expect(mockEvents.map((e) => e.type)).toEqual(['monitor.disconnected']);
    } finally {
      jest.useRealTimers();
    }
  });

  test('ping says offline but the switch still answers (ICMP filtered): nothing changes', async () => {
    await service.hold(cx(), 'always');
    await service.reachabilityChanged('d1', false);
    expect(service.getMonitor('d1').connected).toBe(true);
    expect(mockEvents).toHaveLength(0);
  });

  test('ping says online again: the reconnect does not wait out the backoff', async () => {
    jest.useFakeTimers();
    try {
      await service.hold(cx(), 'always');
      await api.handlers.onClose(1006);
      expect(service.getMonitor('d1').connected).toBe(false);

      await service.reachabilityChanged('d1', true); // no timers advanced
      expect(service.getMonitor('d1').connected).toBe(true);
      expect(api.openNotificationStream).toHaveBeenCalledTimes(2);

      // The backoff retry it replaced is gone
      await jest.advanceTimersByTimeAsync(6000);
      expect(api.openNotificationStream).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a site comes back: reconnects are spaced out, the first at once', async () => {
    jest.useFakeTimers();
    try {
      const apis = new Map();
      DeviceAPIFactory.createDeviceAPI.mockImplementation((device) => {
        if (!apis.has(device.id)) apis.set(device.id, fakeApi([port('1/1/1')]));
        return apis.get(device.id);
      });
      const ids = ['d1', 'd2', 'd3'];
      for (const id of ids) await service.hold(cx({ id, name: id }), 'always');
      for (const id of ids) await apis.get(id).handlers.onClose(1006);
      const connected = () => ids.map((id) => service.getMonitor(id).connected);
      expect(connected()).toEqual([false, false, false]);

      for (const id of ids) await service.reachabilityChanged(id, true);
      expect(connected()).toEqual([true, false, false]);
      // A repeat for one already given a slot doesn't move it back.
      await service.reachabilityChanged('d2', true);

      await jest.advanceTimersByTimeAsync(250);
      expect(connected()).toEqual([true, true, false]);
      await jest.advanceTimersByTimeAsync(250);
      expect(connected()).toEqual([true, true, true]);
      for (const id of ids) expect(apis.get(id).openNotificationStream).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a brought-forward reconnect cancelled by another path can be brought forward again', async () => {
    jest.useFakeTimers();
    try {
      await service.hold(cx(), 'always');
      await api.handlers.onClose(1006);
      const monitor = service.getMonitor('d1');
      expect(await monitor.retryNow(250)).toBe(true);
      expect(monitor.broughtForward).toBe(true);
      // Something else (a disconnect, a recycle) clears the timers before it fires.
      monitor.clearTimers();
      monitor.retryPending = true;
      expect(monitor.broughtForward).toBe(false);
      expect(await monitor.retryNow(0)).toBe(true);
      expect(monitor.connected).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a ping change for a device nobody watches, or one already connected, does nothing', async () => {
    await service.reachabilityChanged('nobody', false);
    await service.hold(cx(), 'always');
    await service.reachabilityChanged('d1', true);
    expect(api.getPortState).toHaveBeenCalledTimes(1);
    expect(api.openNotificationStream).toHaveBeenCalledTimes(1);
  });

  test('stream close: one disconnected event, reconnect, then missed changes and connected', async () => {
    jest.useFakeTimers();
    try {
      await service.hold(cx(), 'always');
      const firstHandlers = api.handlers;
      api.ports = [port('1/1/1', { linkUp: false, speedMbps: null }), port('1/1/2', { linkUp: false, speedMbps: null, poe: null })];

      await firstHandlers.onClose(1006);
      await firstHandlers.onClose(1006); // a stale duplicate must not schedule a second retry
      expect(mockEvents.map((e) => e.type)).toEqual(['monitor.disconnected']);

      await jest.advanceTimersByTimeAsync(6000);
      expect(api.openNotificationStream).toHaveBeenCalledTimes(2);
      expect(mockEvents.map((e) => e.type)).toEqual(['monitor.disconnected', 'port.link.down', 'monitor.connected']);
      expect(service.getMonitor('d1').connected).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test('recycles onto a fresh session before the absolute timeout, without disconnect events', async () => {
    jest.useFakeTimers();
    try {
      await service.hold(cx(), 'always');
      await jest.advanceTimersByTimeAsync(6 * 3600000 + 1000);
      expect(api.closed).toBeGreaterThanOrEqual(1);
      expect(api.logout).toHaveBeenCalled();
      expect(api.openNotificationStream.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(mockEvents.filter((e) => e.type.startsWith('monitor.'))).toEqual([]);
      expect(service.getMonitor('d1').connected).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a resync that had to log in again recycles the stream', async () => {
    api.session = { loginTime: 1 };
    await service.hold(cx(), 'always');
    expect(api.openNotificationStream).toHaveBeenCalledTimes(1);
    api.session = { loginTime: 2 }; // makeAuthenticatedRequest re-logged in after a 401
    await service.getMonitor('d1').safeResync('periodic');
    expect(api.openNotificationStream).toHaveBeenCalledTimes(2);
    expect(api.closed).toBe(1);
  });

  test('a VLAN/description update patches the row and records no event', async () => {
    await service.hold(cx(), 'always');
    await api.handlers.onUpdate({ ...linkFrame(1, true), initial: true });
    mockEmit.mockClear();
    const vlan = { mode: 'trunk', native: 1, nativeTagged: false, allowed: [10], allAllowed: false };
    await api.handlers.onUpdate({
      updates: [{ port: '1/1/1', operation: 'modified', link: { description: 'AP', vlan } }],
      sequences: [{ topic: 't-1/1/1', seq: 2 }],
    });
    expect(mockEvents).toHaveLength(0);
    expect(service.getSnapshot('d1').ports.find((p) => p.port === '1/1/1')).toMatchObject({ description: 'AP', vlan });
    expect(mockEmit).toHaveBeenCalledWith('device:live:port', expect.objectContaining({ port: expect.objectContaining({ vlan }) }));
  });

  test('a port layout change (resync flag) resubscribes without disconnect events', async () => {
    await service.hold(cx(), 'always');
    await api.handlers.onUpdate({ ...linkFrame(1, true), initial: true });
    await api.handlers.onUpdate({
      updates: [{ port: 'lag3', operation: 'modified', resync: true }],
      sequences: [{ topic: 't-lag3', seq: 2 }],
    });
    expect(api.getPortState).toHaveBeenCalledTimes(2);
    expect(api.openNotificationStream).toHaveBeenCalledTimes(2);
    expect(api.closed).toBe(1);
    expect(mockEvents).toHaveLength(0);
  });

  test('no credential is a CapabilityError: reported once, never retried', async () => {
    jest.useFakeTimers();
    try {
      settingsService.getDeviceCredentialsForUse.mockResolvedValueOnce(null);
      const monitor = await service.hold(cx(), 'always');
      expect(monitor.connected).toBe(false);
      expect(monitor.lastError).toMatch(/credential/);
      await jest.advanceTimersByTimeAsync(600000);
      expect(DeviceAPIFactory.createDeviceAPI).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  test('the monitor runs until its last holder releases, then closes and logs out', async () => {
    await service.hold(cx(), 'always');
    await service.hold(cx(), 'view:s1');
    await service.release('d1', 'always');
    expect(service.getMonitor('d1')).not.toBeNull();
    await service.release('d1', 'view:s1');
    expect(service.getMonitor('d1')).toBeNull();
    expect(api.closed).toBe(1);
    expect(api.logout).toHaveBeenCalled();
  });

  test('refuses unsupported devices and enforces LIVE_MAX_CONNECTIONS', async () => {
    await expect(service.hold(cx({ platform: 'aos-s' }), 'always')).rejects.toBeInstanceOf(CapabilityError);
    process.env.LIVE_MAX_CONNECTIONS = '1';
    try {
      await service.hold(cx(), 'always');
      await expect(service.hold(cx({ id: 'd2' }), 'always')).rejects.toThrow(/limit of 1/);
    } finally {
      delete process.env.LIVE_MAX_CONNECTIONS;
    }
  });

  test('boot watches devices with liveMonitoring on', async () => {
    mockDevices.set('d1', cx());
    mockDevices.set('d2', cx({ id: 'd2', liveMonitoring: false }));
    await service.start();
    expect(service.getMonitor('d1')).not.toBeNull();
    expect(service.getMonitor('d2')).toBeNull();
  });
});

describe('LiveViewService', () => {
  let liveView;
  let stateMonitor;
  let api;

  beforeEach(() => {
    jest.isolateModules(() => {
      stateMonitor = require('../../src/services/live/state-monitor.service');
      liveView = require('../../src/services/live/live-view.service');
    });
    api = fakeApi([port('1/1/1')]);
    DeviceAPIFactory.createDeviceAPI.mockReturnValue(api);
    mockDevices.set('d1', cx({ liveMonitoring: false }));
  });

  afterEach(async () => {
    await liveView.stop();
    await stateMonitor.stop();
  });

  test('first viewer starts the monitor and returns its snapshot; last viewer stops both', async () => {
    const snapshot = await liveView.watch('d1', 'sock1');
    expect(snapshot.ports.map((p) => p.port)).toEqual(['1/1/1']);
    await liveView.watch('d1', 'sock2');
    expect(liveView.pollers.has('d1')).toBe(true);

    await liveView.unwatch('d1', 'sock1');
    expect(stateMonitor.getMonitor('d1')).not.toBeNull();
    await liveView.unwatchAll('sock2');
    expect(liveView.pollers.has('d1')).toBe(false);
    expect(stateMonitor.getMonitor('d1')).toBeNull();
  });

  test('samples reuse the monitor session; rates appear from the second sample', async () => {
    await liveView.watch('d1', 'sock1');
    const state = liveView.pollers.get('d1');
    // watch() takes the first sample immediately; let it finish.
    while (state.busy || !state.previous) await new Promise((resolve) => setImmediate(resolve));
    api.getInterfaceCounters.mockResolvedValueOnce({ '1/1/1': { rxBytes: 11000, txBytes: 1000, rxPackets: 11, txPackets: 1, errors: 0 } });
    const now = jest.spyOn(Date, 'now').mockReturnValue(state.previousAt + 10000);
    await liveView.sample('d1', state);
    now.mockRestore();

    const metrics = mockEmit.mock.calls.filter(([event]) => event === 'device:live:metrics').map(([, payload]) => payload);
    expect(metrics[metrics.length - 2].hasRates).toBe(false);
    const last = metrics[metrics.length - 1];
    expect(last.hasRates).toBe(true);
    expect(last.ports['1/1/1']).toMatchObject({ rxBps: 8000, txBps: 0, poeW: 4 });
    expect(last.cpu).toBe(7);
    expect(DeviceAPIFactory.createDeviceAPI).toHaveBeenCalledTimes(1);
  });

  test('unknown device is a 404', async () => {
    await expect(liveView.watch('nope', 'sock1')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('live alerts', () => {
  const device = { id: 'd1', name: 'sw1' };
  let svc;
  beforeEach(() => {
    svc = new StateMonitorService();
    Object.values(mockAlerts).forEach((fn) => fn.mockClear());
  });

  test('only devices with Always monitor on raise alerts', () => {
    svc.holders.set('d1', new Set(['view:1']));
    svc.alertOn(device, { type: 'port.poe.fault', port: '1/1/4', data: { status: 'fault' } });
    expect(mockAlerts.raise).not.toHaveBeenCalled();

    svc.holders.set('d1', new Set(['always', 'view:1']));
    svc.alertOn(device, { type: 'port.poe.fault', port: '1/1/4', data: { status: 'fault' } });
    expect(mockAlerts.raise).toHaveBeenCalledWith('live.poe-fault', expect.objectContaining({ subjectKey: 'd1', port: '1/1/4' }));
  });

  test('PoE up/down clears the port\'s fault; monitor events open and clear monitor-down', () => {
    svc.holders.set('d1', new Set(['always']));
    svc.alertOn(device, { type: 'port.poe.down', port: '1/1/4', data: {} });
    expect(mockAlerts.clear).toHaveBeenCalledWith('live.poe-fault', { subjectKey: 'd1', deviceId: 'd1', port: '1/1/4' });
    svc.alertOn(device, { type: 'monitor.disconnected', port: null, data: { reason: 'socket closed' } });
    expect(mockAlerts.raise).toHaveBeenCalledWith('live.monitor-down', expect.objectContaining({ message: 'socket closed' }));
    svc.alertOn(device, { type: 'monitor.connected', port: null, data: {} });
    expect(mockAlerts.clear).toHaveBeenCalledWith('live.monitor-down', { subjectKey: 'd1', deviceId: 'd1' });
    svc.alertOn(device, { type: 'port.link.down', port: '1/1/4', data: {} });
    expect(mockAlerts.raise).toHaveBeenCalledTimes(1);
  });

  test('turning Always monitor off resolves the device\'s live alerts', async () => {
    await svc.setAlwaysOn(device, false);
    expect(mockAlerts.clearDevice).toHaveBeenCalledWith('d1', ['live.poe-fault', 'live.monitor-down']);
  });
});
