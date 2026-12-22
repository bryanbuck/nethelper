/**
 * GET /api/v1/devices/:id/availability: monthly ping availability from the
 * hourly ping history. ping-rollup.service is spied; its own unit test covers
 * the grouping.
 */
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createFakePrisma } = require('../helpers/fake-prisma');

const mockPrisma = createFakePrisma();
const DEVICE = '00000000-0000-4000-8000-000000000001';
mockPrisma.reportConfig = { findFirst: jest.fn(async () => null) };
mockPrisma.$queryRaw = jest.fn(async () => []);
mockPrisma.device = { findUnique: jest.fn(async ({ where }) => (where.id === DEVICE ? { id: DEVICE } : null)) };
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const app = require('../../src/app');
const pingRollup = require('../../src/services/ping-rollup.service');
const availabilityReport = require('../../src/services/reports/availability.report');

let token;
const deviceId = DEVICE;
beforeAll(async () => {
  const viewer = await mockPrisma.user.create({ data: { email: 'v@example.com', name: 'Viewer', role: 'viewer', password: 'x' } });
  token = jwt.sign({ userId: viewer.id }, process.env.JWT_SECRET);
});
afterEach(() => jest.restoreAllMocks());

const get = (id, query = '') => request(app).get(`/api/v1/devices/${id}/availability${query}`).set('Authorization', `Bearer ${token}`);

test('returns the months for every role, passing the time zone and count through', async () => {
  const data = { timeZone: 'Europe/Paris', retentionDays: 90, months: [{ month: '2026-12', uptimePct: 99.5 }] };
  const spy = jest.spyOn(pingRollup, 'months').mockResolvedValue(data);
  const months = [{ month: '2026-12', availability: 99.98 }];
  jest.spyOn(availabilityReport, 'deviceMonths').mockResolvedValue(months);
  const res = await get(deviceId, '?tz=Europe%2FParis&months=6');
  expect(res.status).toBe(200);
  expect(res.body.data).toEqual({ ...data, status: { timeZone: expect.any(String), months } });
  expect(spy).toHaveBeenCalledWith(deviceId, { tz: 'Europe/Paris', months: '6' });
});

test('a bad time zone is a 400', async () => {
  jest.spyOn(pingRollup, 'months').mockRejectedValue(new pingRollup.PingRollupError('Unknown time zone: Mars/Olympus'));
  const res = await get(deviceId, '?tz=Mars%2FOlympus');
  expect(res.status).toBe(400);
  expect(res.body.error).toMatch(/Unknown time zone/);
});

test('an unknown device is a 404, a malformed id a 400', async () => {
  const spy = jest.spyOn(pingRollup, 'months');
  expect((await get('00000000-0000-4000-8000-0000000000ff')).status).toBe(404);
  expect((await get('nope')).status).toBe(400);
  expect(spy).not.toHaveBeenCalled();
});
