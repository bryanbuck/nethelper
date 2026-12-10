/**
 * Personal API tokens: the self-service and admin routes, the MCP token check
 * (authenticateApiToken) and the REST API's refusal of tokens.
 */
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createFakePrisma } = require('../helpers/fake-prisma');

const mockPrisma = createFakePrisma();
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const app = require('../../src/app');
const { authenticateApiToken } = require('../../src/middleware/auth.middleware');
const apiTokenService = require('../../src/services/api-token.service');

const jwtFor = (u) => jwt.sign({ userId: u.id }, process.env.JWT_SECRET, { expiresIn: '5m' });
const as = (u, req) => req.set('Authorization', `Bearer ${jwtFor(u)}`);

// What the MCP endpoint will mount: the token check, then a handler that
// echoes what it learned.
const mcp = express();
mcp.get('/probe', authenticateApiToken, (req, res) => res.json({ user: req.user, apiToken: req.apiToken }));

let admin;
let operator;
let viewer;
beforeEach(async () => {
  mockPrisma.user.rows.length = 0;
  mockPrisma.apiToken.rows.length = 0;
  mockPrisma.auditLog.rows.length = 0;
  mockPrisma.deviceGroup.rows.length = 0;
  admin = await mockPrisma.user.create({ data: { email: 'a@example.com', name: 'Admin', role: 'admin', password: 'x' } });
  operator = await mockPrisma.user.create({ data: { email: 'o@example.com', name: 'Operator', role: 'operator', password: 'x' } });
  viewer = await mockPrisma.user.create({ data: { email: 'v@example.com', name: 'Viewer', role: 'viewer', password: 'x' } });
});

async function createToken(user, body = {}) {
  const res = await as(user, request(app).post('/api/v1/api-tokens')).send({ name: 'Claude Desktop', ...body });
  return res;
}

describe('creating a token', () => {
  test('returns the token once, stores only its hash, and audits it', async () => {
    const res = await createToken(viewer);
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const { token, id, prefix, role, dataClasses, expiresAt } = res.body.data;
    expect(token).toMatch(/^nh_[A-Za-z0-9_-]{43}$/);
    expect(token.slice(3, 9)).toBe(prefix);
    expect(role).toBe('viewer');
    expect(dataClasses).toEqual(['inventory', 'network']);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now() + 89 * 86400000);

    const [row] = mockPrisma.apiToken.rows;
    expect(row.tokenHash).toBe(apiTokenService.hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);

    const list = await as(viewer, request(app).get('/api/v1/api-tokens'));
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].id).toBe(id);
    expect(list.body.data[0].token).toBeUndefined();
    expect(list.body.data[0].tokenHash).toBeUndefined();

    const [entry] = mockPrisma.auditLog.rows;
    expect(entry).toMatchObject({ action: 'api-token.created', entity: 'ApiToken', entityId: id, userId: viewer.id });
    expect(JSON.stringify(entry)).not.toContain(token);
  });

  test('is capped at the creator\'s role', async () => {
    const res = await createToken(viewer, { role: 'operator' });
    expect(res.status).toBe(403);
    expect((await createToken(admin, { role: 'viewer' })).body.data.role).toBe('viewer');
  });

  test('only an admin can grant the config class', async () => {
    expect((await createToken(operator, { dataClasses: ['inventory', 'config'] })).status).toBe(403);
    const res = await createToken(admin, { dataClasses: ['config', 'inventory'] });
    expect(res.status).toBe(201);
    expect(res.body.data.dataClasses).toEqual(['inventory', 'config']);
  });

  test('refuses unknown classes, bad expiry and unknown groups', async () => {
    expect((await createToken(viewer, { dataClasses: ['secrets'] })).status).toBe(400);
    expect((await createToken(viewer, { expiresInDays: 0 })).status).toBe(400);
    expect((await createToken(viewer, { expiresInDays: 366 })).status).toBe(400);
    expect((await createToken(viewer, { deviceScope: { groupIds: ['nope'] } })).status).toBe(400);
    mockPrisma.deviceGroup.rows.push({ id: 'g1' });
    const res = await createToken(viewer, { deviceScope: { groupIds: ['g1', 'g1'] } });
    expect(res.status).toBe(201);
    expect(res.body.data.deviceScope).toEqual({ groupIds: ['g1'] });
  });

  test('a user holds at most 20', async () => {
    for (let i = 0; i < 20; i += 1) expect((await createToken(viewer, { name: `t${i}` })).status).toBe(201);
    expect((await createToken(viewer, { name: 'one more' })).status).toBe(400);
  });
});

describe('using a token', () => {
  test('the MCP check accepts it with the effective access', async () => {
    const { token, id } = (await createToken(operator, { dataClasses: ['inventory', 'identity'] })).body.data;
    const res = await request(mcp).get('/probe').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: operator.id, role: 'operator' });
    expect(res.body.apiToken).toEqual({ id, name: 'Claude Desktop', role: 'operator', dataClasses: ['inventory', 'identity'], deviceScope: null });
    expect(mockPrisma.apiToken.rows[0].lastUsedAt).toBeInstanceOf(Date);
  });

  test('the REST API refuses it', async () => {
    const { token } = (await createToken(admin)).body.data;
    const res = await request(app).get('/api/v1/devices').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('API_TOKEN_NOT_ACCEPTED');
  });

  test('the MCP check refuses a session JWT, an unknown token and an expired one', async () => {
    expect((await request(mcp).get('/probe').set('Authorization', `Bearer ${jwtFor(admin)}`)).status).toBe(401);
    expect((await request(mcp).get('/probe').set('Authorization', 'Bearer nh_unknown')).status).toBe(401);
    const { token } = (await createToken(admin)).body.data;
    mockPrisma.apiToken.rows[0].expiresAt = new Date(Date.now() - 1000);
    const res = await request(mcp).get('/probe').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('API token expired');
  });

  test('a demoted owner demotes the token, and config goes with operator', async () => {
    const { token } = (await createToken(admin, { dataClasses: ['inventory', 'config'] })).body.data;
    admin.role = 'viewer';
    mockPrisma.user.rows.find((u) => u.id === admin.id).role = 'viewer';
    const res = await request(mcp).get('/probe').set('Authorization', `Bearer ${token}`);
    expect(res.body.user.role).toBe('viewer');
    expect(res.body.apiToken.dataClasses).toEqual(['inventory']);
  });
});

describe('revoking and admin actions', () => {
  test('a user revokes their own token; another user\'s is a 404', async () => {
    const { id, token } = (await createToken(viewer)).body.data;
    expect((await as(operator, request(app).delete(`/api/v1/api-tokens/${id}`))).status).toBe(404);
    expect((await as(viewer, request(app).delete(`/api/v1/api-tokens/${id}`))).status).toBe(200);
    expect(mockPrisma.apiToken.rows).toHaveLength(0);
    expect((await request(mcp).get('/probe').set('Authorization', `Bearer ${token}`)).status).toBe(401);
    expect(mockPrisma.auditLog.rows.map((r) => r.action)).toEqual(['api-token.created', 'api-token.revoked']);
  });

  test('an admin lists everyone\'s tokens and revokes any', async () => {
    const { id } = (await createToken(viewer)).body.data;
    await createToken(operator);
    expect((await as(operator, request(app).get('/api/v1/api-tokens/all'))).status).toBe(403);
    const all = await as(admin, request(app).get('/api/v1/api-tokens/all'));
    expect(all.body.data).toHaveLength(2);
    expect(all.body.data.map((t) => t.user.email).sort()).toEqual(['o@example.com', 'v@example.com']);
    expect((await as(admin, request(app).delete(`/api/v1/api-tokens/${id}`))).status).toBe(200);
  });

  test('an admin grants the config class; it applies only while the role allows', async () => {
    const op = (await createToken(operator)).body.data;
    const vw = (await createToken(viewer)).body.data;
    const grant = (id) => as(admin, request(app).patch(`/api/v1/api-tokens/${id}/data-classes`)).send({ dataClasses: ['inventory', 'config'] });
    expect((await as(operator, request(app).patch(`/api/v1/api-tokens/${op.id}/data-classes`)).send({ dataClasses: ['config'] })).status).toBe(403);
    expect((await grant(op.id)).body.data.dataClasses).toEqual(['inventory', 'config']);
    expect((await request(mcp).get('/probe').set('Authorization', `Bearer ${op.token}`)).body.apiToken.dataClasses).toEqual(['inventory', 'config']);
    await grant(vw.id);
    expect((await request(mcp).get('/probe').set('Authorization', `Bearer ${vw.token}`)).body.apiToken.dataClasses).toEqual(['inventory']);
    expect(mockPrisma.auditLog.rows.filter((r) => r.action === 'api-token.data-classes')).toHaveLength(2);
  });

  test('an admin password reset revokes the user\'s tokens', async () => {
    await createToken(operator);
    await createToken(operator, { name: 'second' });
    await createToken(viewer);
    const res = await as(admin, request(app).post(`/api/v1/users/${operator.id}/reset-password`)).send({ password: 'a brand new password' });
    expect(res.status).toBe(200);
    expect(mockPrisma.apiToken.rows.map((t) => t.userId)).toEqual([viewer.id]);
    expect(mockPrisma.auditLog.rows.at(-1)).toMatchObject({ action: 'api-token.revoked-all', entityId: operator.id, changes: { count: 2, reason: 'password-reset' } });
  });
});

describe('effectiveAccess', () => {
  test('takes the lower role and drops unknown classes', () => {
    expect(apiTokenService.effectiveAccess(
      { role: 'admin', dataClasses: ['bogus', 'network', 'config'], deviceScope: { groupIds: ['g'] } },
      { role: 'operator' },
    )).toEqual({ role: 'operator', dataClasses: ['network', 'config'], deviceScope: { groupIds: ['g'] } });
    expect(apiTokenService.effectiveAccess({ role: 'viewer', dataClasses: ['config'] }, { role: 'admin' }))
      .toEqual({ role: 'viewer', dataClasses: [], deviceScope: null });
  });
});
