/**
 * One Activity item in detail (services/event-detail.service.js): whether it
 * is still so, how often it happened, what was going on around it, and that a
 * block that can't be read doesn't take the panel down.
 */
const mockFn = () => jest.fn();
const mockPrisma = {
  device: { findUnique: mockFn(), findMany: mockFn() },
  deviceEvent: { findUnique: mockFn(), findFirst: mockFn(), findMany: mockFn(), count: mockFn() },
  configBackup: { findUnique: mockFn(), findFirst: mockFn(), findMany: mockFn(), count: mockFn() },
  alert: { findUnique: mockFn(), findMany: mockFn(), count: mockFn() },
  cloudAlarm: { findUnique: mockFn(), findMany: mockFn(), count: mockFn() },
  checkEvent: { findUnique: mockFn(), findFirst: mockFn(), findMany: mockFn(), count: mockFn() },
  serviceCheck: { findMany: mockFn() },
  deviceLink: { findMany: mockFn() },
  deviceTopologyState: { findUnique: mockFn() },
  cloudIntegration: { findUnique: mockFn() },
  cloudStatusCheck: { findUnique: mockFn(), findMany: mockFn() },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/device.service', () => ({ withCloudChecks: async (rows) => rows }));
jest.mock('../../src/services/ports/port-view.service', () => ({ getPorts: jest.fn() }));
jest.mock('../../src/services/watched-device.service', () => ({ connectedTo: jest.fn() }));

const activity = require('../../src/services/activity.service');
const portView = require('../../src/services/ports/port-view.service');
const watchedDevices = require('../../src/services/watched-device.service');
const { parseActivityId } = require('../../src/constants/activity');
const { detail, stateFamily } = require('../../src/services/event-detail.service');

const ID = '11111111-1111-4111-8111-111111111111';
const at = (hhmm) => new Date(`2026-12-20T${hhmm}:00Z`);
const SWITCH = {
  id: 'd1', name: 'SW1', type: 'switch', vendor: 'aruba', platform: 'aos-cx', managementMode: 'direct', pingStatus: 'online', macAddress: 'aa:bb:cc:00:00:01',
};
const portRow = (extra = {}) => ({
  port: '1/1/5', label: '1/1/5', description: null, linkUp: true, uplink: false, poe: null, stp: null, vlan: null, note: null, expected: null, neighbors: [], clients: [], ...extra,
});

let near;
beforeEach(() => {
  jest.clearAllMocks();
  for (const model of Object.values(mockPrisma)) {
    for (const [name, fn] of Object.entries(model)) fn.mockResolvedValue({ findMany: [], count: 0 }[name] ?? null);
  }
  mockPrisma.device.findUnique.mockResolvedValue(SWITCH);
  portView.getPorts.mockResolvedValue({ lastSuccessAt: at('12:00'), ports: [portRow()] });
  watchedDevices.connectedTo.mockResolvedValue(null);
  near = jest.spyOn(activity, 'list').mockResolvedValue({ items: [] });
});
afterEach(() => near.mockRestore());

const event = (type, extra = {}) => ({ id: ID, deviceId: 'd1', type, port: null, data: { previous: 'online' }, source: 'ping', occurredAt: at('10:00'), device: { type: 'switch' }, ...extra });

test('ids: the feed\'s own, a phase only where there is one', () => {
  expect(parseActivityId(`event:${ID}`)).toEqual({ kind: 'event', id: ID, phase: null });
  expect(parseActivityId(`alert:${ID}:resolved`)).toEqual({ kind: 'alert', id: ID, phase: 'resolved' });
  expect(parseActivityId(`cloud-alarm:${ID}:cleared`)).toEqual({ kind: 'cloud-alarm', id: ID, phase: 'cleared' });
  for (const bad of ['', 'event:1', `event:${ID}:opened`, `alert:${ID}:raised`, `user:${ID}`, `alert:${ID}; drop`]) expect(parseActivityId(bad)).toBeNull();
});

test('state families', () => {
  expect(['ping.offline', 'port.link.down', 'port.poe.fault', 'device.restarted', 'connection.moved'].map(stateFamily))
    .toEqual(['ping.', 'port.link.', 'port.poe.', null, null]);
});

test('an id that is not stored any more is null', async () => {
  expect(await detail(`event:${ID}`)).toBeNull();
  expect(await detail('nonsense')).toBeNull();
});

describe('is it still so', () => {
  test('an outage with nothing after it is ongoing', async () => {
    mockPrisma.deviceEvent.findUnique.mockResolvedValue(event('ping.offline'));
    const { current, guide } = await detail(`event:${ID}`);
    expect(current).toMatchObject({ state: 'ongoing', since: at('10:00'), until: null });
    expect(guide.key).toBe('event:ping.offline');
  });

  test('a recovery says what it ended and since when, and counts the outages', async () => {
    mockPrisma.deviceEvent.findUnique.mockResolvedValue(event('ping.online', { data: { previous: 'offline' } }));
    mockPrisma.deviceEvent.findFirst.mockImplementation(async ({ where }) => (where.occurredAt?.lt ? { type: 'ping.offline', occurredAt: at('09:20') } : null));
    mockPrisma.deviceEvent.count.mockResolvedValue(6);
    const { current, repeats } = await detail(`event:${ID}`);
    expect(current).toMatchObject({ state: 'ongoing', before: { type: 'ping.offline', at: at('09:20') } });
    expect(repeats).toMatchObject({ type: 'ping.offline', count: 6, days: 30 });
  });

  test('a restart is a moment; an alert follows its row; a point alarm has no end', async () => {
    mockPrisma.deviceEvent.findUnique.mockResolvedValue(event('device.restarted', { data: {} }));
    expect((await detail(`event:${ID}`)).current.state).toBe('moment');

    mockPrisma.alert.findUnique.mockResolvedValue({
      id: ID, rule: 'backup.failed', severity: 'warning', status: 'resolved', deviceId: 'd1', port: null, title: 't', message: 'm', data: {}, dedupKey: 'k', firstSeenAt: at('09:00'), resolvedAt: at('09:30'), resolvedBy: 'auto',
    });
    const alert = await detail(`alert:${ID}`);
    expect(alert.current).toMatchObject({ state: 'over', until: at('09:30') });
    expect(alert.item.id).toBe(`alert:${ID}:opened`);
    expect(alert.alert).not.toHaveProperty('dedupKey');

    mockPrisma.cloudAlarm.findUnique.mockResolvedValue({
      id: ID, provider: 'juniper_mist', type: 'sw_bpdu_error', name: 'Switch BPDU Error', severity: 'warning', stateful: false, status: 'event', deviceId: 'd1', siteName: null, summary: 'x', count: 1, raisedAt: at('10:00'), clearedAt: null, data: { ports: ['ge-0/0/8'] }, integrationId: 'i1',
    });
    const alarm = await detail(`cloud-alarm:${ID}:raised`);
    expect(alarm.current.state).toBe('moment');
    expect(portView.getPorts).toHaveBeenCalledWith('d1', { port: 'ge-0/0/8' });
  });
});

test('events around it leave out the item itself (either phase) and anything over 15 minutes away', async () => {
  mockPrisma.cloudAlarm.findUnique.mockResolvedValue({
    id: ID, provider: 'aruba_central', type: 'Switch Reboot', name: 'Switch Reboot', severity: 'critical', stateful: true, status: 'cleared', deviceId: 'd1', siteName: 'HQ', count: 1, raisedAt: at('10:00'), clearedAt: at('10:10'), data: {}, integrationId: 'i1',
  });
  near.mockResolvedValue({
    items: [
      { id: 'event:a', at: at('10:12') }, { id: `cloud-alarm:${ID}:cleared`, at: at('10:10') },
      { id: `cloud-alarm:${ID}:raised`, at: at('10:00') }, { id: 'event:b', at: at('09:50') }, { id: 'event:c', at: at('09:40') },
    ],
  });
  const { nearby } = await detail(`cloud-alarm:${ID}:raised`);
  expect(nearby).toMatchObject({ minutes: 15, total: 2 });
  expect(nearby.items.map((i) => i.id)).toEqual(['event:a', 'event:b']);
});

test('other devices lost at the same moment are listed once each, from when the outage began', async () => {
  // The alert opened 5 minutes after the device went quiet (its settle time).
  mockPrisma.alert.findUnique.mockResolvedValue({
    id: ID, rule: 'device.watched-offline', severity: 'warning', status: 'open', deviceId: 'd1', port: null, title: 't', message: 'm', data: {}, dedupKey: 'k', firstSeenAt: at('10:05'), resolvedAt: null,
  });
  mockPrisma.deviceEvent.findFirst.mockResolvedValue({ occurredAt: at('10:00') });
  const other = { id: 'd2', name: 'SW2', type: 'switch', managementMode: 'direct', pingStatus: 'offline' };
  mockPrisma.deviceEvent.findMany.mockResolvedValue([
    { type: 'ping.offline', occurredAt: at('10:01'), device: other }, { type: 'cloud.offline', occurredAt: at('10:03'), device: other },
  ]);
  const { blocks } = await detail(`alert:${ID}`);
  expect(blocks.elsewhere).toEqual({ minutes: 5, total: 1, devices: [{ id: 'd2', name: 'SW2', status: 'offline', type: 'ping.offline', at: at('10:01') }] });
  const window = mockPrisma.deviceEvent.findMany.mock.calls[0][0].where;
  expect(window.occurredAt).toEqual({ gte: at('09:55'), lte: at('10:05') });
  expect(window.deviceId).toEqual({ not: 'd1' });
});

describe('where it is plugged in', () => {
  const upstream = { id: 'd9', name: 'EX-1', type: 'switch', managementMode: 'direct', pingStatus: 'online', macAddress: 'd420b02000fa' };
  const offlineAp = {
    id: ID, provider: 'juniper_mist', type: 'ap_offline', name: 'Offline (Marvis)', severity: 'critical', stateful: true, status: 'active', deviceId: 'd1', siteName: 'Branch', count: 1, raisedAt: at('10:00'), clearedAt: null, integrationId: 'i1',
  };
  test('the switch and port Mist names for an offline AP come first, and are the switch\'s, not the AP\'s', async () => {
    mockPrisma.cloudAlarm.findUnique.mockResolvedValue({ ...offlineAp, data: { connectedTo: { mac: 'd4:20:b0:20:00:fa', name: 'EX-1', port: 'ge-0/0/4' } } });
    mockPrisma.device.findMany.mockResolvedValue([upstream]);
    const { blocks } = await detail(`cloud-alarm:${ID}`);
    expect(blocks.connection.links[0]).toMatchObject({ source: 'alarm', switchName: 'EX-1', port: 'ge-0/0/4', device: { id: 'd9', status: 'online' } });
    expect(portView.getPorts).toHaveBeenCalledWith('d9', { port: 'ge-0/0/4' });
    expect(blocks.port).toBeUndefined();
  });
  test('else the neighbors that see it; the newest old one when none does now', async () => {
    mockPrisma.cloudAlarm.findUnique.mockResolvedValue({ ...offlineAp, data: {} });
    const link = (id, active, lastSeen) => ({ localPort: '1/1/1', lastSeen, source: 'lldp', active, device: { ...upstream, id, name: id } });
    mockPrisma.deviceLink.findMany.mockResolvedValue([link('x', false, at('09:00')), link('y', false, at('08:00'))]);
    expect((await detail(`cloud-alarm:${ID}`)).blocks.connection).toMatchObject({ total: 1, links: [{ switchName: 'x' }] });
  });
});

test('the last config change comes with the backup it differs from; a first capture is no change', async () => {
  mockPrisma.deviceEvent.findUnique.mockResolvedValue(event('ping.offline'));
  mockPrisma.configBackup.findFirst.mockImplementation(async ({ where }) => (where.hasChanges ? { id: 'b2', createdAt: at('08:00'), trigger: 'scheduled' } : { id: 'b1', createdAt: at('02:00'), trigger: 'scheduled' }));
  expect((await detail(`event:${ID}`)).blocks.config).toMatchObject({ change: { id: 'b2' }, previous: { id: 'b1' }, isEvent: false });

  mockPrisma.configBackup.findFirst.mockImplementation(async ({ where }) => (where.hasChanges ? { id: 'b1', createdAt: at('08:00'), trigger: 'manual' } : null));
  expect((await detail(`event:${ID}`)).blocks.config).toEqual({ change: null, days: 7 });
});

test('a failing block is left out and the rest still answers', async () => {
  mockPrisma.deviceEvent.findUnique.mockResolvedValue(event('port.link.down', { port: '1/1/5' }));
  portView.getPorts.mockRejectedValue(new Error('boom'));
  near.mockRejectedValue(new Error('boom'));
  const result = await detail(`event:${ID}`);
  expect(result.blocks.port).toBeUndefined();
  expect(result.nearby).toBeNull();
  expect(result.guide.title).toBe('Port lost its link');
});

test('a site-level alarm has no device and reads nothing about one', async () => {
  mockPrisma.cloudAlarm.findUnique.mockResolvedValue({
    id: ID, provider: 'juniper_mist', type: 'minis_dhcp_failure', name: 'DHCP failure', severity: 'critical', stateful: true, status: 'cleared', deviceId: null, siteName: 'Branch', count: 1, raisedAt: at('10:00'), clearedAt: at('11:00'), data: {}, integrationId: 'i1',
  });
  const result = await detail(`cloud-alarm:${ID}:cleared`);
  expect(result).toMatchObject({ device: null, openAlerts: [], nearby: null, item: { siteName: 'Branch', device: null } });
  expect(near).not.toHaveBeenCalled();
});
