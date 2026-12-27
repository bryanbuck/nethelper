/** GET /api/v1/activity/:id: ids, status codes, and that a viewer may read it. */
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createFakePrisma } = require('../helpers/fake-prisma');

const mockPrisma = createFakePrisma();
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const app = require('../../src/app');
const eventDetail = require('../../src/services/event-detail.service');

const ID = '00000000-0000-4000-8000-000000000001';
let token;
beforeAll(async () => {
  const viewer = await mockPrisma.user.create({ data: { email: 'v@example.com', name: 'Viewer', role: 'viewer', password: 'x' } });
  token = jwt.sign({ userId: viewer.id }, process.env.JWT_SECRET);
});
afterEach(() => jest.restoreAllMocks());

const get = (id) => request(app).get(`/api/v1/activity/${encodeURIComponent(id)}`).set('Authorization', `Bearer ${token}`);

test('a viewer reads one item by the feed\'s id', async () => {
  const spy = jest.spyOn(eventDetail, 'detail').mockResolvedValue({ item: { id: `alert:${ID}:opened` } });
  const res = await get(`alert:${ID}:opened`);
  expect(res.status).toBe(200);
  expect(res.body.data.item.id).toBe(`alert:${ID}:opened`);
  expect(spy).toHaveBeenCalledWith(`alert:${ID}:opened`);
});

test('400 for an id that isn\'t one, 404 when it is no longer stored, 401 signed out', async () => {
  const spy = jest.spyOn(eventDetail, 'detail').mockResolvedValue(null);
  expect((await get('nonsense')).status).toBe(400);
  expect(spy).not.toHaveBeenCalled();
  expect((await get(`event:${ID}`)).status).toBe(404);
  expect((await request(app).get(`/api/v1/activity/event:${ID}`)).status).toBe(401);
});

test('the list takes a group and text, and refuses a bad group or overlong text', async () => {
  const spy = jest.spyOn(require('../../src/services/activity.service'), 'list').mockResolvedValue({ items: [], nextBefore: null, categories: [] });
  const list = (query) => request(app).get('/api/v1/activity').query(query).set('Authorization', `Bearer ${token}`);
  expect((await list({ groupId: ID, q: 'core' })).status).toBe(200);
  expect(spy).toHaveBeenCalledWith(expect.objectContaining({ groupId: ID, q: 'core' }));
  expect((await list({ groupId: 'nope' })).status).toBe(400);
  expect((await list({ q: 'x'.repeat(101) })).status).toBe(400);
});
