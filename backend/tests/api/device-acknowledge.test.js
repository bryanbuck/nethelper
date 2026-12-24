/**
 * POST /api/v1/devices/acknowledge: the body reaches the alert service as an
 * acknowledgement or its undo, and a malformed one is refused.
 * tests/unit/offline-ack.test.js covers what they do.
 */
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createFakePrisma } = require('../helpers/fake-prisma');

const mockPrisma = createFakePrisma();
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const app = require('../../src/app');
const alertService = require('../../src/services/alert.service');

const ID = '3f1f0c1e-6f0a-4c53-9a54-1d3b6a3f0c11';
let user;
let token;
beforeAll(async () => {
  user = await mockPrisma.user.create({ data: { email: 'o@example.com', name: 'Operator', role: 'operator', password: 'x' } });
  token = jwt.sign({ userId: user.id }, process.env.JWT_SECRET);
});
afterEach(() => jest.restoreAllMocks());

const post = (body) => request(app).post('/api/v1/devices/acknowledge').set('Authorization', `Bearer ${token}`).send(body);

test('acknowledges, and takes it back', async () => {
  const ack = jest.spyOn(alertService, 'acknowledgeDevices').mockResolvedValue({ updated: 1, notOffline: 0 });
  const undo = jest.spyOn(alertService, 'unacknowledgeDevices').mockResolvedValue({ updated: 1 });
  const res = await post({ ids: [ID], acknowledged: true });
  expect(res.status).toBe(200);
  expect(res.body.data).toEqual({ updated: 1, notOffline: 0 });
  expect(ack).toHaveBeenCalledWith([ID], expect.objectContaining({ id: user.id }));
  expect((await post({ ids: [ID], acknowledged: false })).body.data).toEqual({ updated: 1 });
  expect(undo).toHaveBeenCalledWith([ID]);
});

test.each([
  [{ ids: [], acknowledged: true }],
  [{ ids: ['nope'], acknowledged: true }],
  [{ ids: [ID] }],
])('refuses %j', async (body) => {
  expect((await post(body)).status).toBe(400);
});
