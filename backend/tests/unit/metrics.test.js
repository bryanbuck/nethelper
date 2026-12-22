/**
 * Metrics for monitoring tools (services/metrics/metrics.service.js): what a
 * scrape holds, device scope, the admin-only health sections, a failing
 * section, and the cache.
 */
const mockPrisma = {
  device: { findMany: jest.fn() },
  configBackup: { groupBy: jest.fn() },
  alert: { groupBy: jest.fn() },
  portClient: { groupBy: jest.fn() },
  cloudIntegration: { findMany: jest.fn() },
  cloudStatusCheck: { findMany: jest.fn() },
  appBackupRun: { findFirst: jest.fn() },
  serviceCheck: { findMany: jest.fn() },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/run-stats', () => ({ stats: jest.fn() }));
jest.mock('../../src/services/ping-monitor.service', () => ({ stats: jest.fn() }));
jest.mock('../../src/config/bull', () => ({ listQueues: jest.fn() }));

const metrics = require('../../src/services/metrics/metrics.service');
const runStats = require('../../src/services/run-stats');
const pingMonitor = require('../../src/services/ping-monitor.service');
const bull = require('../../src/config/bull');

const ALL = { all: true, where: {}, whereVia: () => ({}) };
const scoped = (ids) => ({ all: false, where: { id: { in: ids } }, whereVia: (r) => ({ [`${r}Id`]: { in: ids } }) });
const deps = (scope = ALL) => ({ resolveScope: jest.fn(async () => scope) });

const SWITCH = {
  id: 'sw1', name: 'Core "A"', ipAddress: '10.0.0.2', type: 'switch', vendor: 'aruba', platform: 'aos-cx', location: 'IDF 1',
  managementMode: 'cloud', pingEnabled: true, pingStatus: 'offline', pingResponseTime: 4, pingLastSeen: new Date('2026-12-19T10:00:00Z'), cloudStatus: 'online',
};
const PRINTER = {
  id: 'p1', name: 'Printer', ipAddress: '10.0.0.9', type: 'endpoint', vendor: 'other', platform: null, location: null,
  managementMode: 'direct', pingEnabled: true, pingStatus: 'online', pingResponseTime: 12, pingLastSeen: new Date('2026-12-19T10:05:00Z'), cloudStatus: 'offline',
};

function seed() {
  mockPrisma.device.findMany.mockResolvedValue([SWITCH, PRINTER]);
  mockPrisma.configBackup.groupBy.mockImplementation(async ({ where }) => (where.hasChanges
    ? [{ deviceId: 'sw1', _max: { createdAt: new Date('2026-12-18T00:00:00Z') } }]
    : [{ deviceId: 'sw1', _max: { createdAt: new Date('2026-12-19T02:00:00Z') } }]));
  mockPrisma.alert.groupBy.mockImplementation(async ({ by }) => (by.includes('rule')
    ? [{ rule: 'device.offline', severity: 'critical', status: 'open', _count: { _all: 2 } }]
    : [{ deviceId: 'sw1', _count: { _all: 2 } }]));
  mockPrisma.portClient.groupBy.mockResolvedValue([{ deviceId: 'sw1', _count: { _all: 17 } }]);
  mockPrisma.cloudIntegration.findMany.mockResolvedValue([{ id: 'ci1', name: 'Prod Central', provider: 'aruba_central' }]);
  mockPrisma.cloudStatusCheck.findMany.mockResolvedValue([{
    integrationId: 'ci1', syncStatus: 'failed', syncedAt: new Date('2026-12-19T09:00:00Z'), syncSucceededAt: new Date('2026-12-19T08:00:00Z'), syncDevices: 40, checkedAt: null,
  }]);
  mockPrisma.serviceCheck.findMany.mockResolvedValue([
    {
      id: 'c1', name: 'Web', type: 'tls', deviceId: 'p1', status: 'degraded', enabled: true, lastCheckedAt: new Date('2026-12-19T10:00:00Z'), lastLatencyMs: 250, lastData: { daysLeft: 12, validTo: '2027-01-01T00:00:00.000Z' },
    },
    {
      id: 'c2', name: 'DNS', type: 'dns', deviceId: null, status: 'down', enabled: true, lastCheckedAt: new Date('2026-12-19T10:00:00Z'), lastLatencyMs: 5000, lastData: null,
    },
    {
      id: 'c3', name: 'Off', type: 'tcp', deviceId: 'p1', status: 'paused', enabled: false, lastCheckedAt: null, lastLatencyMs: null, lastData: null,
    },
  ]);
  mockPrisma.appBackupRun.findFirst.mockResolvedValue({ status: 'success', startedAt: new Date('2026-12-19T03:00:00Z'), finishedAt: new Date('2026-12-19T03:01:00Z') });
  runStats.stats.mockReturnValue([{
    name: 'topology', intervalMs: 3600000, last: { at: '2026-12-19T09:00:00.000Z', durationMs: 42000, ok: true }, running: null, overruns: 0, failed: 1, skipped: 2,
  }]);
  pingMonitor.stats.mockResolvedValue({
    enabled: true, config: { intervalMs: 60000 }, overruns: 0, last: { at: '2026-12-19T10:05:00.000Z', durationMs: 8000, answered: 30, missed: 2, notPinged: 1 },
  });
  bull.listQueues.mockReturnValue([{ name: 'ping', queue: { getJobCounts: async () => ({ waiting: 0, active: 1, delayed: 0, failed: 3, completed: 99 }) } }]);
}

const render = async (access, scope) => {
  metrics.clearCache();
  return metrics.render(access, deps(scope));
};

beforeEach(() => {
  jest.clearAllMocks();
  seed();
});

describe('service checks', () => {
  test('up, degraded, latency and certificate; nothing for a paused check but its info', async () => {
    const text = await render({ role: 'viewer', deviceScope: null });
    expect(text).toContain('nethelper_check_info{check_id="c2",type="dns",name="DNS"} 1');
    expect(text).toContain('nethelper_check_up{check_id="c1",device_id="p1",type="tls"} 1');
    expect(text).toContain('nethelper_check_up{check_id="c2",type="dns"} 0');
    expect(text).toContain('nethelper_check_degraded{check_id="c1"} 1');
    expect(text).toContain('nethelper_check_latency_seconds{check_id="c1"} 0.25');
    expect(text).not.toContain('nethelper_check_latency_seconds{check_id="c2"}');
    expect(text).toContain('nethelper_check_certificate_days_left{check_id="c1"} 12');
    expect(text).toContain('nethelper_check_certificate_expiry_timestamp_seconds{check_id="c1"} 1798761600');
    expect(text).not.toContain('nethelper_check_up{check_id="c3"');
    expect(text).toContain('nethelper_metrics_section_ok{section="checks"} 1');
  });

  test('a scoped token reads only the checks on its devices', async () => {
    await render({ role: 'viewer', deviceScope: { groupIds: ['g1'] } }, scoped(['p1']));
    expect(mockPrisma.serviceCheck.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { deviceId: { in: ['p1'] } } }));
  });
});

describe('device series', () => {
  test('a direct device with ping off is unknown, not offline', async () => {
    mockPrisma.device.findMany.mockResolvedValue([{ ...SWITCH, managementMode: 'direct', pingEnabled: false, pingStatus: null, cloudStatus: 'offline' }]);
    const text = await render({ role: 'viewer', deviceScope: null });
    expect(text).toContain('nethelper_device_status{device_id="sw1",status="unknown"} 1');
    expect(text).toContain('nethelper_device_status{device_id="sw1",status="offline"} 0');
  });

  test('info labels, displayed status as a state set, ping, cloud, backups, alerts, clients', async () => {
    const text = await render({ role: 'viewer', deviceScope: null });
    expect(text).toContain('nethelper_device_info{device_id="sw1",name="Core \\"A\\"",ip="10.0.0.2",class="network",type="switch",vendor="aruba",platform="aos-cx",management_mode="cloud",location="IDF 1"} 1');
    expect(text).toContain('class="watched"');
    // Cloud online + ping offline on a cloud device is warning (utils/device-status.js).
    expect(text).toContain('nethelper_device_status{device_id="sw1",status="warning"} 1');
    expect(text).toContain('nethelper_device_status{device_id="sw1",status="online"} 0');
    expect(text).toContain('nethelper_device_status{device_id="p1",status="online"} 1');
    expect(text).toContain('nethelper_device_ping_up{device_id="sw1"} 0');
    // RTT only while it answers.
    expect(text).not.toMatch(/nethelper_device_ping_rtt_seconds\{device_id="sw1"\}/);
    expect(text).toContain('nethelper_device_ping_rtt_seconds{device_id="p1"} 0.012');
    expect(text).toContain('nethelper_device_cloud_up{device_id="sw1"} 1');
    expect(text).not.toMatch(/nethelper_device_cloud_up\{device_id="p1"\}/);
    expect(text).toContain('nethelper_device_config_backup_last_success_timestamp_seconds{device_id="sw1"} 1797645600');
    expect(text).toContain('nethelper_device_config_last_change_timestamp_seconds{device_id="sw1"} 1797552000');
    // Watched devices have no config backups.
    expect(text).not.toMatch(/config_backup_last_success_timestamp_seconds\{device_id="p1"\}/);
    expect(text).toContain('nethelper_device_alerts_open{device_id="sw1"} 2');
    expect(text).toContain('nethelper_device_alerts_open{device_id="p1"} 0');
    expect(text).toContain('nethelper_device_port_clients{device_id="sw1"} 17');
    expect(text).toContain('nethelper_alerts{rule="device.offline",severity="critical",status="open"} 2');
  });

  test('a device with ping turned off has no ping series', async () => {
    mockPrisma.device.findMany.mockResolvedValue([{ ...SWITCH, pingEnabled: false, pingStatus: null }]);
    const text = await render({ role: 'viewer', deviceScope: null });
    expect(text).not.toContain('nethelper_device_ping_up');
  });

  test('a scoped token reads only its devices and their alerts', async () => {
    await render({ role: 'viewer', deviceScope: { groupIds: ['g1'] } }, scoped(['sw1']));
    expect(mockPrisma.device.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['sw1'] } } }));
    const fleet = mockPrisma.alert.groupBy.mock.calls.find(([args]) => args.by.includes('rule'))[0];
    expect(fleet.where).toEqual({ status: { in: ['open', 'acknowledged'] }, deviceId: { in: ['sw1'] } });
  });

  test('no devices in scope: no per-device queries', async () => {
    mockPrisma.device.findMany.mockResolvedValue([]);
    const text = await render({ role: 'viewer', deviceScope: { groupIds: ['g1'] } }, scoped([]));
    expect(mockPrisma.configBackup.groupBy).not.toHaveBeenCalled();
    expect(text).not.toContain('nethelper_device_info');
    expect(text).toContain('nethelper_metrics_section_ok{section="devices"} 1');
  });
});

describe('cloud integrations', () => {
  test('info, last sync and its success, listed devices', async () => {
    const text = await render({ role: 'viewer', deviceScope: null });
    expect(text).toContain('nethelper_cloud_integration_info{integration_id="ci1",name="Prod Central",provider="aruba_central"} 1');
    expect(text).toContain('nethelper_cloud_integration_sync_ok{integration_id="ci1"} 0');
    expect(text).toContain('nethelper_cloud_integration_devices{integration_id="ci1"} 40');
    expect(text).not.toContain('nethelper_cloud_integration_last_status_check_timestamp_seconds');
  });
});

describe('NetHelper health', () => {
  test('only for an admin role', async () => {
    const viewer = await render({ role: 'operator', deviceScope: null });
    expect(viewer).not.toMatch(/nethelper_job_|nethelper_ping_sweep|nethelper_queue_jobs|nethelper_app_backup|process_resident_memory_bytes/);
    expect(runStats.stats).not.toHaveBeenCalled();
    expect(viewer).not.toContain('section="jobs"');

    const admin = await render({ role: 'admin', deviceScope: null });
    expect(admin).toContain('nethelper_job_last_run_duration_seconds{job="topology"} 42');
    expect(admin).toContain('nethelper_job_skipped_total{job="topology"} 2');
    expect(admin).toContain('# TYPE nethelper_job_skipped_total counter');
    expect(admin).toContain('nethelper_ping_sweep_last_duration_seconds 8');
    expect(admin).toContain('nethelper_ping_sweep_last_devices{result="missed"} 2');
    expect(admin).toContain('nethelper_queue_jobs{queue="ping",state="failed"} 3');
    expect(admin).not.toContain('state="completed"');
    expect(admin).toContain('nethelper_app_backup_last_run_ok 1');
    expect(admin).toMatch(/^process_resident_memory_bytes \d+$/m);
  });
});

describe('robustness and caching', () => {
  test('a failing section is left out and marked, the rest still answer', async () => {
    mockPrisma.cloudIntegration.findMany.mockRejectedValue(new Error('db down'));
    const text = await render({ role: 'viewer', deviceScope: null });
    expect(text).toContain('nethelper_metrics_section_ok{section="cloud"} 0');
    expect(text).toContain('nethelper_metrics_section_ok{section="devices"} 1');
    expect(text).toContain('nethelper_device_info');
    expect(text).toMatch(/^nethelper_info\{version="[^"]+"\} 1$/m);
  });

  test('a scrape is reused while fresh, per access; concurrent scrapes share one build', async () => {
    metrics.clearCache();
    const d = deps();
    const access = { role: 'viewer', deviceScope: null };
    const [a, b] = await Promise.all([metrics.render(access, d), metrics.render(access, d)]);
    expect(a).toBe(b);
    await metrics.render(access, d);
    expect(mockPrisma.device.findMany).toHaveBeenCalledTimes(1);
    await metrics.render({ role: 'admin', deviceScope: null }, d);
    expect(mockPrisma.device.findMany).toHaveBeenCalledTimes(2);
  });

  test('cache keys separate admin from not, and scopes by their groups in any order', () => {
    expect(metrics.cacheKey({ role: 'viewer', deviceScope: null })).toBe(metrics.cacheKey({ role: 'operator', deviceScope: null }));
    expect(metrics.cacheKey({ role: 'admin', deviceScope: null })).not.toBe(metrics.cacheKey({ role: 'viewer', deviceScope: null }));
    expect(metrics.cacheKey({ role: 'viewer', deviceScope: { groupIds: ['b', 'a'] } })).toBe(metrics.cacheKey({ role: 'viewer', deviceScope: { groupIds: ['a', 'b'] } }));
    expect(metrics.cacheKey({ role: 'viewer', deviceScope: { groupIds: [] } })).not.toBe(metrics.cacheKey({ role: 'viewer', deviceScope: null }));
  });
});
