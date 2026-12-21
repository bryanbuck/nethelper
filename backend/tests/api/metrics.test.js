/**
 * The metrics endpoints (GET /metrics, /metrics/inventory, /metrics/check):
 * the site's opt-in, API-token sign-in, the metrics data class, the access
 * passed to the builders, and the response formats. What they hold is
 * tests/unit/metrics.test.js, metrics-inventory.test.js and metrics-check.test.js.
 */
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createFakePrisma } = require('../helpers/fake-prisma');

const mockPrisma = createFakePrisma();
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const app = require('../../src/app');
const apiTokenService = require('../../src/services/api-token.service');
const metricsService = require('../../src/services/metrics/metrics.service');
const inventoryService = require('../../src/services/metrics/inventory.service');
const checkService = require('../../src/services/metrics/check.service');
const monitoringConfig = require('../../src/services/metrics/monitoring-config.service');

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
  jest.spyOn(monitoringConfig, 'metricsActive').mockResolvedValue(true);
  jest.spyOn(metricsService, 'render').mockResolvedValue('nethelper_info{version="test"} 1\n');
});

describe('while an admin has not turned metrics export on', () => {
  test('every metrics path is a 404 that says how to turn it on, before any token check', async () => {
    const token = await tokenFor(viewer, { dataClasses: ['metrics'] });
    monitoringConfig.metricsActive.mockResolvedValue(false);
    for (const path of ['/metrics', '/metrics/inventory', '/metrics/check']) {
      const none = await request(app).get(path);
      expect(none.status).toBe(404);
      expect(none.body.error).toMatch(/Settings → Monitoring/);
      expect((await request(app).get(path).set('Authorization', `Bearer ${token}`)).status).toBe(404);
    }
    expect(metricsService.render).not.toHaveBeenCalled();
  });

  test('no token can be given the metrics class; other classes still can', async () => {
    monitoringConfig.metricsActive.mockResolvedValue(false);
    await expect(tokenFor(viewer, { dataClasses: ['metrics'] })).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/turned off/) });
    await expect(tokenFor(viewer, { dataClasses: ['inventory'] })).resolves.toMatch(/^nh_/);
  });

  test('an admin cannot add the class to a token, but a token that has it keeps it through other edits', async () => {
    const plain = await tokenFor(admin, { dataClasses: ['inventory'] });
    expect(plain).toMatch(/^nh_/);
    await tokenFor(admin, { name: 'Zabbix', dataClasses: ['metrics'] });
    monitoringConfig.metricsActive.mockResolvedValue(false);
    const [first, second] = mockPrisma.apiToken.rows;
    await expect(apiTokenService.setDataClasses(admin, first.id, ['inventory', 'metrics'], null)).rejects.toMatchObject({ statusCode: 400 });
    await expect(apiTokenService.setDataClasses(admin, second.id, ['inventory', 'metrics'], null)).resolves.toBeTruthy();
  });

  test('a failure reading the setting is a 503, not an open door', async () => {
    monitoringConfig.metricsActive.mockRejectedValue(new Error('db down'));
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain('db down');
  });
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
  for (const path of ['/metrics', '/metrics/inventory', '/metrics/check']) {
    const res = await request(app).post(path);
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe('GET');
  }
});

describe('GET /metrics/inventory', () => {
  const get = (token, query = '') => request(app).get(`/metrics/inventory${query}`).set('Authorization', `Bearer ${token}`);

  test('a JSON array for the token\'s access, optionally one class', async () => {
    jest.spyOn(inventoryService, 'inventory').mockResolvedValue([{ id: 'd1', name: 'core-sw1' }]);
    const token = await tokenFor(viewer, { dataClasses: ['metrics'] });
    const res = await get(token, '?class=network');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual([{ id: 'd1', name: 'core-sw1' }]);
    expect(inventoryService.inventory).toHaveBeenCalledWith({ role: 'viewer', deviceScope: null }, { class: 'network' });
    expect((await get(token, '?class=printers')).status).toBe(400);
  });

  test('needs the metrics class', async () => {
    const res = await get(await tokenFor(viewer, { dataClasses: ['inventory'] }));
    expect(res.status).toBe(403);
  });

  test('a failure is a 500 without detail', async () => {
    jest.spyOn(inventoryService, 'inventory').mockRejectedValue(new Error('secret detail'));
    const res = await get(await tokenFor(viewer, { dataClasses: ['metrics'] }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret detail');
  });
});

describe('GET /metrics/check', () => {
  const get = (token, query = '') => request(app).get(`/metrics/check${query}`).set('Authorization', `Bearer ${token}`);

  test('one line of plugin output, the device passed through; JSON on request', async () => {
    jest.spyOn(checkService, 'check').mockResolvedValue(checkService.result('CRITICAL', 'core-sw1 is offline', [{ label: 'open_alerts', value: 1 }]));
    const token = await tokenFor(viewer, { dataClasses: ['metrics'] });
    const res = await get(token, '?device=core-sw1');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(res.text).toBe('NETHELPER CRITICAL - core-sw1 is offline | open_alerts=1;;;0\n');
    expect(checkService.check).toHaveBeenCalledWith({ role: 'viewer', deviceScope: null }, { device: 'core-sw1' });

    const json = await get(token, '?format=json');
    expect(json.body).toMatchObject({ state: 'CRITICAL', code: 2, summary: 'core-sw1 is offline' });
    expect(checkService.check).toHaveBeenLastCalledWith({ role: 'viewer', deviceScope: null }, { device: undefined });
  });

  test('a failure is still a plugin result: UNKNOWN, without detail', async () => {
    jest.spyOn(checkService, 'check').mockRejectedValue(new Error('secret detail'));
    const res = await get(await tokenFor(viewer, { dataClasses: ['metrics'] }));
    expect(res.status).toBe(200);
    expect(res.text).toBe('NETHELPER UNKNOWN - NetHelper could not read its data\n');
  });
});

test('the REST API still refuses a metrics token', async () => {
  const res = await request(app).get('/api/v1/devices').set('Authorization', `Bearer ${await tokenFor(viewer, { dataClasses: ['metrics'] })}`);
  expect(res.status).toBe(401);
  expect(res.body.code).toBe('API_TOKEN_NOT_ACCEPTED');
});
