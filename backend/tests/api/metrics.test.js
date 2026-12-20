/**
 * The metrics endpoint (GET /metrics): API-token sign-in, the metrics data
 * class, the access passed to the builder, and the response format. What a
 * scrape holds is tests/unit/metrics.test.js.
 */
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createFakePrisma } = require('../helpers/fake-prisma');

const mockPrisma = createFakePrisma();
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const app = require('../../src/app');
const apiTokenService = require('../../src/services/api-token.service');
const metricsService = require('../../src/services/metrics/metrics.service');

const scrape = (token) => request(app).get('/metrics').set('Authorization', `Bearer ${token}`);

let viewer;
let admin;
async function tokenFor(user, body = {}) {
  const { token } = await apiTokenService.create(user, { name: 'Prometheus', ...body }, null);
  return token;
}

beforeEach(async () => {
  jest.restoreAllMocks();
  mockPrisma.user.rows.length = 0;
  mockPrisma.apiToken.rows.length = 0;
  viewer = await mockPrisma.user.create({ data: { email: 'v@example.com', name: 'Viewer', role: 'viewer', password: 'x' } });
  admin = await mockPrisma.user.create({ data: { email: 'a@example.com', name: 'Admin', role: 'admin', password: 'x' } });
  jest.spyOn(metricsService, 'render').mockResolvedValue('nethelper_info{version="test"} 1\n');
});

test('no token, a JWT, an unknown token and an expired token are refused with 401', async () => {
  const none = await request(app).get('/metrics');
  expect(none.status).toBe(401);
  expect(none.headers['www-authenticate']).toMatch(/^Bearer/);
  const jwtToken = jwt.sign({ userId: viewer.id }, process.env.JWT_SECRET, { expiresIn: '5m' });
  expect((await scrape(jwtToken)).status).toBe(401);
  expect((await scrape(`nh_${'A'.repeat(43)}`)).body.error).toBe('Invalid API token');
  const token = await tokenFor(viewer, { dataClasses: ['metrics'] });
  mockPrisma.apiToken.rows[0].expiresAt = new Date(Date.now() - 1000);
  expect((await scrape(token)).body.error).toBe('API token expired');
  expect(metricsService.render).not.toHaveBeenCalled();
});

test('a token without the metrics class is refused with 403, even with every other class', async () => {
  const res = await scrape(await tokenFor(admin, { dataClasses: ['inventory', 'network', 'identity', 'config'] }));
  expect(res.status).toBe(403);
  expect(res.body.error).toMatch(/metrics data class/);
  expect(metricsService.render).not.toHaveBeenCalled();
});

test('a viewer may give their own token the metrics class and scrape', async () => {
  const res = await scrape(await tokenFor(viewer, { dataClasses: ['metrics'] }));
  expect(res.status).toBe(200);
  expect(res.headers['content-type']).toBe('text/plain; version=0.0.4; charset=utf-8');
  expect(res.headers['cache-control']).toBe('no-store');
  expect(res.text).toBe('nethelper_info{version="test"} 1\n');
  expect(metricsService.render).toHaveBeenCalledWith({ role: 'viewer', deviceScope: null });
});

test('the builder gets the effective role (the lower of token and owner) and the device scope', async () => {
  if (!mockPrisma.deviceGroup.rows.some((g) => g.id === 'g1')) mockPrisma.deviceGroup.rows.push({ id: 'g1' });
  const token = await tokenFor(admin, { dataClasses: ['metrics'], deviceScope: { groupIds: ['g1'] } });
  expect((await scrape(token)).status).toBe(200);
  expect(metricsService.render).toHaveBeenLastCalledWith({ role: 'admin', deviceScope: { groupIds: ['g1'] } });
  // The owner is demoted: the token reads as an operator from then on.
  mockPrisma.user.rows.find((u) => u.id === admin.id).role = 'operator';
  await scrape(token);
  expect(metricsService.render).toHaveBeenLastCalledWith({ role: 'operator', deviceScope: { groupIds: ['g1'] } });
});

test('a failed build is a 500 without detail', async () => {
  metricsService.render.mockRejectedValue(new Error('secret detail'));
  const res = await scrape(await tokenFor(viewer, { dataClasses: ['metrics'] }));
  expect(res.status).toBe(500);
  expect(JSON.stringify(res.body)).not.toContain('secret detail');
});

test('other methods are 405', async () => {
  const res = await request(app).post('/metrics');
  expect(res.status).toBe(405);
  expect(res.headers.allow).toBe('GET');
});

test('the REST API still refuses a metrics token', async () => {
  const res = await request(app).get('/api/v1/devices').set('Authorization', `Bearer ${await tokenFor(viewer, { dataClasses: ['metrics'] })}`);
  expect(res.status).toBe(401);
  expect(res.body.code).toBe('API_TOKEN_NOT_ACCEPTED');
});
