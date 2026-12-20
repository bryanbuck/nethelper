/**
 * Settings -> Monitoring (monitoring-config.service.js): the metrics export
 * opt-in (off until an admin turns it on), the server's hard off, and the
 * device link templates.
 */
const mockRows = [];
const mockPrisma = {
  monitoringConfig: {
    findFirst: jest.fn(async () => mockRows[0] || null),
    create: jest.fn(async ({ data }) => {
      const row = { id: 'm1', metricsEnabled: false, deviceLinks: [], createdAt: new Date(), updatedAt: new Date(), ...data };
      mockRows.push(row);
      return row;
    }),
    update: jest.fn(async ({ data }) => Object.assign(mockRows[0], data, { updatedAt: new Date() })),
  },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/audit.service', () => ({ record: jest.fn(async () => null) }));

const audit = require('../../src/services/audit.service');
const service = require('../../src/services/metrics/monitoring-config.service');

const admin = { id: 'u1', role: 'admin' };

beforeEach(() => {
  mockRows.length = 0;
  service.invalidate();
  jest.clearAllMocks();
  delete process.env.METRICS_ENABLED;
});

afterAll(() => {
  delete process.env.METRICS_ENABLED;
});

test('off with no row: a new install has metrics export off and no links', async () => {
  expect(await service.metricsActive()).toBe(false);
  expect(await service.get()).toEqual({
    metricsEnabled: false, metricsAvailable: true, metricsActive: false, deviceLinks: [], updatedAt: null,
  });
});

test('an admin turns it on; the change is audited and read at once (cache dropped)', async () => {
  expect(await service.metricsActive()).toBe(false);
  const saved = await service.update({ metricsEnabled: true }, admin, null);
  expect(saved.metricsActive).toBe(true);
  expect(await service.metricsActive()).toBe(true);
  expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
    action: 'monitoring.updated', entity: 'MonitoringConfig', userId: 'u1', changes: { metricsEnabled: true },
  }));
  // Saving the same value again changes nothing worth an audit row.
  await service.update({ metricsEnabled: true }, admin, null);
  expect(audit.record).toHaveBeenCalledTimes(1);
});

test('METRICS_ENABLED=false is a hard off whatever the setting says', async () => {
  await service.update({ metricsEnabled: true }, admin, null);
  process.env.METRICS_ENABLED = 'false';
  expect(await service.metricsActive()).toBe(false);
  expect(await service.get()).toMatchObject({ metricsEnabled: true, metricsAvailable: false, metricsActive: false });
});

test('device links are trimmed, kept in order and audited by label', async () => {
  const saved = await service.update({
    deviceLinks: [
      { label: ' Zabbix ', url: ' https://zabbix.example.com/zabbix.php?action=search&search={{name}} ' },
      { label: 'Grafana', url: 'https://grafana.example.com/d/abc?var-ip={{ ip }}' },
      { label: 'Web UI', url: 'https://{{ip}}/' },
    ],
  }, admin, null);
  expect(saved.deviceLinks).toEqual([
    { label: 'Zabbix', url: 'https://zabbix.example.com/zabbix.php?action=search&search={{name}}' },
    { label: 'Grafana', url: 'https://grafana.example.com/d/abc?var-ip={{ ip }}' },
    { label: 'Web UI', url: 'https://{{ip}}/' },
  ]);
  expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ changes: { deviceLinks: ['Zabbix', 'Grafana', 'Web UI'] } }));
});

test.each([
  [[{ label: '', url: 'https://x.example.com' }], /label is required/],
  [[{ label: 'x'.repeat(41), url: 'https://x.example.com' }], /at most 40/],
  [[{ label: 'A', url: '' }], /URL is required/],
  [[{ label: 'A', url: 'javascript:alert(1)' }], /http:\/\/ or https:\/\//],
  [[{ label: 'A', url: '{{name}}' }], /http:\/\/ or https:\/\//],
  [[{ label: 'A', url: 'ftp://x.example.com/{{ip}}' }], /http:\/\/ or https:\/\//],
  [[{ label: 'A', url: 'https://x.example.com/{{password}}' }], /unknown placeholder \{\{password\}\}/],
  [[{ label: 'A', url: `https://x.example.com/${'a'.repeat(500)}` }], /at most 500/],
  [[{ label: 'A', url: 'https://exa mple.com' }], /not a valid URL/],
  [Array.from({ length: 6 }, () => ({ label: 'A', url: 'https://x.example.com' })), /At most 5/],
  ['https://x.example.com', /must be a list/],
])('refused: %j', async (deviceLinks, message) => {
  await expect(service.update({ deviceLinks }, admin, null)).rejects.toThrow(message);
  expect(mockPrisma.monitoringConfig.create).not.toHaveBeenCalled();
});

test('a body with nothing to change, or a non-boolean switch, is a 400', async () => {
  await expect(service.update({}, admin, null)).rejects.toMatchObject({ statusCode: 400 });
  await expect(service.update({ metricsEnabled: 'yes' }, admin, null)).rejects.toThrow(/true or false/);
});
