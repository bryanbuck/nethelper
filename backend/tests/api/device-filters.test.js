/**
 * The Devices list's filters over GET /api/v1/devices: comma-separated values
 * reach the service, values outside a fixed set are refused, and
 * GET /devices/locations lists every location. The device service is spied;
 * tests/unit/device-filters.test.js covers the queries.
 */
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createFakePrisma } = require('../helpers/fake-prisma');

const mockPrisma = createFakePrisma();
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const app = require('../../src/app');
const deviceService = require('../../src/services/device.service');

let token;
beforeAll(async () => {
  const viewer = await mockPrisma.user.create({ data: { email: 'v@example.com', name: 'Viewer', role: 'viewer', password: 'x' } });
  token = jwt.sign({ userId: viewer.id }, process.env.JWT_SECRET);
});
afterEach(() => jest.restoreAllMocks());

const get = (path) => request(app).get(`/api/v1/devices${path}`).set('Authorization', `Bearer ${token}`);

test('GET /devices passes every filter through, lists as given', async () => {
  const spy = jest.spyOn(deviceService, 'getDevices').mockResolvedValue([]);
  const query = 'status=offline,warning&vendor=aruba&platform=aos-cx,none&cloud=none,i1'
    + '&connection=failed&monitoring=ping-off&location=Bldg%201,%20floor%202&credential=any&group=none';
  const res = await get(`?${query}`);
  expect(res.status).toBe(200);
  expect(spy.mock.calls[0][0]).toMatchObject({
    status: 'offline,warning',
    vendor: 'aruba',
    platform: 'aos-cx,none',
    cloud: 'none,i1',
    connection: 'failed',
    monitoring: 'ping-off',
    location: 'Bldg 1, floor 2',
    credential: 'any',
    group: 'none',
  });
});

test.each([
  ['status', 'offline,sideways'],
  ['vendor', 'nokia'],
  ['platform', 'any'],
  ['connection', 'maybe'],
  ['monitoring', 'ping-on'],
  ['type', 'router'],
])('GET /devices refuses %s=%s', async (key, value) => {
  const spy = jest.spyOn(deviceService, 'getDevices');
  const res = await get(`?${key}=${value}`);
  expect(res.status).toBe(400);
  expect(spy).not.toHaveBeenCalled();
});

test('GET /devices/locations returns the service\'s list, per class', async () => {
  const spy = jest.spyOn(deviceService, 'getLocations').mockResolvedValue(['Bldg 1', 'Lab']);
  const res = await get('/locations?class=network');
  expect(res.status).toBe(200);
  expect(res.body.data).toEqual(['Bldg 1', 'Lab']);
  expect(spy).toHaveBeenCalledWith('network');
  expect((await get('/locations?class=nope')).status).toBe(400);
});
