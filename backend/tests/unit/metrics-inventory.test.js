/**
 * GET /metrics/inventory's content (inventory.service.js): one plain object
 * per device in scope, "" for missing text, groups sorted, class filter.
 */
const mockPrisma = { device: { findMany: jest.fn() } };
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const metricsService = require('../../src/services/metrics/metrics.service');
const { inventory } = require('../../src/services/metrics/inventory.service');

const ALL = { all: true, where: {}, whereVia: () => ({}) };
const resolveScope = jest.fn(async () => ALL);

const switchRow = {
  id: 'd1', name: 'core-sw1', ipAddress: '10.0.0.2', type: 'switch', category: null,
  vendor: 'aruba', platform: 'aos-cx', model: '6200F', serial: 'SG00001', macAddress: 'aa:bb:cc:00:00:01',
  firmwareVersion: 'ML.10.16', location: 'HQ', managementMode: 'cloud', pingEnabled: true,
  pingStatus: 'offline', cloudStatus: 'online',
  cloudIntegration: { provider: 'aruba_central', name: 'Prod Central' },
  deviceGroups: [{ name: 'Core' }, { name: 'Access' }],
};
const printerRow = {
  id: 'd2', name: 'printer-1', ipAddress: null, type: 'endpoint', category: 'printer',
  vendor: 'other', platform: null, model: '', serial: null, macAddress: null,
  firmwareVersion: null, location: null, managementMode: 'direct', pingEnabled: true,
  pingStatus: null, cloudStatus: 'offline', cloudIntegration: null, deviceGroups: [],
};

beforeEach(() => {
  metricsService.clearCache();
  jest.clearAllMocks();
  mockPrisma.device.findMany.mockResolvedValue([switchRow, printerRow]);
});

test('one entry per device, plain values, "" for what is missing', async () => {
  const list = await inventory({ role: 'viewer', deviceScope: null }, {}, { resolveScope });
  expect(list).toEqual([
    {
      id: 'd1', name: 'core-sw1', ip: '10.0.0.2', class: 'network', type: 'switch', category: '',
      vendor: 'aruba', platform: 'aos-cx', model: '6200F', serial: 'SG00001', mac: 'aa:bb:cc:00:00:01',
      firmware: 'ML.10.16', location: 'HQ', managementMode: 'cloud', cloud: 'aruba_central', cloudName: 'Prod Central',
      groups: ['Access', 'Core'], group: 'Access', status: 'warning', pingEnabled: true,
    },
    {
      id: 'd2', name: 'printer-1', ip: '', class: 'watched', type: 'endpoint', category: 'printer',
      vendor: 'other', platform: '', model: '', serial: '', mac: '', firmware: '', location: '',
      managementMode: 'direct', cloud: '', cloudName: '', groups: [], group: '', status: 'unknown', pingEnabled: true,
    },
  ]);
});

test('the token\'s scope and the class filter go into the query', async () => {
  const scoped = { all: false, where: { id: { in: ['d1'] } }, whereVia: () => ({}) };
  await inventory({ role: 'viewer', deviceScope: { groupIds: ['g1'] } }, { class: 'network' }, { resolveScope: async () => scoped });
  expect(mockPrisma.device.findMany.mock.calls[0][0].where).toEqual({ AND: [{ id: { in: ['d1'] } }, { type: { not: 'endpoint' } }] });
  await inventory({ role: 'viewer', deviceScope: null }, { class: 'watched' }, { resolveScope });
  expect(mockPrisma.device.findMany.mock.calls[1][0].where).toEqual({ AND: [{}, { type: 'endpoint' }] });
});

test('the select never reaches credentials or config', async () => {
  await inventory({ role: 'admin', deviceScope: null }, {}, { resolveScope });
  const { select } = mockPrisma.device.findMany.mock.calls[0][0];
  expect(Object.keys(select)).not.toEqual(expect.arrayContaining(['apiCredential']));
  expect(select.apiCredentialId).toBeUndefined();
  expect(select.metadata).toBeUndefined();
});

test('cached per access and class', async () => {
  const access = { role: 'viewer', deviceScope: null };
  await inventory(access, {}, { resolveScope });
  await inventory(access, {}, { resolveScope });
  expect(mockPrisma.device.findMany).toHaveBeenCalledTimes(1);
  await inventory(access, { class: 'network' }, { resolveScope });
  expect(mockPrisma.device.findMany).toHaveBeenCalledTimes(2);
});
