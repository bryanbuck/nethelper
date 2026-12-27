/**
 * Config drift over /api/v1/backups: validation and wiring. The service is
 * spied (unit test config-drift.test.js); role-gates.test.js covers who may call.
 */
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createFakePrisma } = require('../helpers/fake-prisma');

const mockPrisma = createFakePrisma();
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const app = require('../../src/app');
const drift = require('../../src/services/config-drift.service');

const D1 = '00000000-0000-4000-8000-000000000001';
const B1 = '00000000-0000-4000-8000-0000000000b1';
const tokens = {};
beforeAll(async () => {
  for (const role of ['operator', 'viewer']) {
    const user = await mockPrisma.user.create({ data: { email: `${role}@example.com`, name: role, role, password: 'x' } });
    tokens[role] = jwt.sign({ userId: user.id }, process.env.JWT_SECRET);
  }
});
afterEach(() => jest.restoreAllMocks());

const call = (method, path, body, role = 'operator') => request(app)[method](`/api/v1/backups${path}`).set('Authorization', `Bearer ${tokens[role]}`).send(body);

test('a viewer reads the states, not the diff', async () => {
  jest.spyOn(drift, 'list').mockResolvedValue({ devices: [], counts: {} });
  const diff = jest.spyOn(drift, 'diff');
  expect((await call('get', '/drift', undefined, 'viewer')).body).toEqual({ success: true, data: { devices: [], counts: {} } });
  expect((await call('get', `/drift/${D1}/diff`, undefined, 'viewer')).status).toBe(403);
  expect(diff).not.toHaveBeenCalled();
});

test('accepting passes the backup, the note and who, and answers with the new state', async () => {
  const accept = jest.spyOn(drift, 'accept').mockResolvedValue({ deviceId: D1, kind: 'cli' });
  jest.spyOn(drift, 'get').mockResolvedValue({ state: 'matches' });
  const res = await call('post', '/baselines', { backupId: B1, note: ' ok ' });
  expect(res.body.data).toEqual({ state: 'matches' });
  expect(accept.mock.calls[0][0]).toMatchObject({ backupId: B1, note: 'ok', user: { name: 'operator' } });
});

test.each([
  ['/baselines', {}],
  ['/baselines', { backupId: 'nope' }],
  ['/baselines', { backupId: B1, note: 'x'.repeat(501) }],
  ['/baselines/bulk', { backupIds: [] }],
  ['/baselines/bulk', { backupIds: [B1, 'nope'] }],
])('POST %s rejects %j', async (path, body) => {
  const spies = [jest.spyOn(drift, 'accept'), jest.spyOn(drift, 'acceptMany')];
  expect((await call('post', path, body)).status).toBe(400);
  spies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
});

test('bulk accept and remove reach the service', async () => {
  const bulk = jest.spyOn(drift, 'acceptMany').mockResolvedValue({ accepted: [], skipped: [] });
  const remove = jest.spyOn(drift, 'remove').mockResolvedValue();
  jest.spyOn(drift, 'get').mockResolvedValue({ state: 'unknown' });
  expect((await call('post', '/baselines/bulk', { backupIds: [B1] })).body.data).toEqual({ accepted: [], skipped: [] });
  expect(bulk.mock.calls[0][0]).toMatchObject({ backupIds: [B1] });
  expect((await call('delete', `/baselines/${D1}`)).status).toBe(200);
  expect(remove.mock.calls[0][0]).toMatchObject({ deviceId: D1 });
});
