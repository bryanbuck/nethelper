/** GET /reports, GET /reports/:id and the time zone setting. The figures are covered by unit tests. */
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createFakePrisma } = require('../helpers/fake-prisma');

const mockPrisma = createFakePrisma();
let mockRow = null;
mockPrisma.reportConfig = {
  findFirst: jest.fn(async () => mockRow),
  create: jest.fn(async ({ data }) => { mockRow = { id: 'r1', ...data }; return mockRow; }),
  update: jest.fn(async ({ data }) => { mockRow = { ...mockRow, ...data }; return mockRow; }),
};
mockPrisma.monthlySummary = { findMany: jest.fn(async () => []) };
mockPrisma.auditLog = { create: jest.fn(async ({ data }) => data) };
mockPrisma.device = { findMany: jest.fn(async () => []) };
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const app = require('../../src/app');
const reports = require('../../src/services/reports');

const tokens = {};
beforeAll(async () => {
  for (const role of ['viewer', 'admin']) {
    const user = await mockPrisma.user.create({ data: { email: `${role}@example.com`, name: role, role, password: 'x' } });
    tokens[role] = jwt.sign({ userId: user.id }, process.env.JWT_SECRET);
  }
});
beforeEach(() => reports.clearCache());
const call = (method, path, role = 'viewer') => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[role]}`);

test('every role lists the reports and reads one', async () => {
  const list = await call('get', '/reports');
  expect(list.body.data.reports.map((r) => r.id)).toEqual(['summary', 'availability', 'problems', 'inventory', 'config-protection']);
  expect(list.body.data.savedMonths).toEqual([]);
  const one = await call('get', '/reports/inventory?period=7d');
  expect(one.status).toBe(200);
  expect(one.body.data).toMatchObject({ id: 'inventory', period: { key: '7d' }, filters: { class: 'network' } });
});

test('one build answers everyone who asks within a minute', async () => {
  mockPrisma.device.findMany.mockClear();
  await Promise.all([call('get', '/reports/inventory'), call('get', '/reports/inventory'), call('get', '/reports/inventory', 'admin')]);
  expect(mockPrisma.device.findMany).toHaveBeenCalledTimes(1);
});

test('a failed build is not remembered', async () => {
  mockPrisma.device.findMany.mockRejectedValueOnce(new Error('down'));
  expect((await call('get', '/reports/inventory')).status).toBe(500);
  expect((await call('get', '/reports/inventory')).status).toBe(200);
});

test('unknown reports are 404, bad periods and filters 400', async () => {
  expect((await call('get', '/reports/nope')).status).toBe(404);
  for (const q of ['period=1y', 'vendor=acme', 'group=1', 'class=all']) expect((await call('get', `/reports/inventory?${q}`)).status).toBe(400);
});

test('admins set the time zone, a bad name is refused, null returns to the server\'s', async () => {
  expect((await call('put', '/settings/reports', 'viewer').send({ timeZone: 'Europe/Paris' })).status).toBe(403);
  expect((await call('put', '/settings/reports', 'admin').send({ timeZone: 'Mars/Olympus' })).status).toBe(400);
  expect((await call('put', '/settings/reports', 'admin').send({ timeZone: 'Europe/Paris' })).body.data).toMatchObject({ activeTimeZone: 'Europe/Paris' });
  expect((await call('get', '/settings/reports')).body.data.timeZone).toBe('Europe/Paris');
  const back = (await call('put', '/settings/reports', 'admin').send({ timeZone: null })).body.data;
  expect(back.activeTimeZone).toBe(back.serverTimeZone);
});
