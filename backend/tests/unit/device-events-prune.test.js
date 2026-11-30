/**
 * device-events prune: old events go in batches, except each device's newest
 * ping.* and cloud.* event, which is its History lane's starting state.
 */
const mockPrisma = {
  $queryRaw: jest.fn(async () => [{ id: 'keep-ping' }, { id: 'keep-cloud' }]),
  $executeRaw: jest.fn(async () => 3),
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/websocket/socket.handler', () => ({ getIO: () => { throw new Error('no io'); } }));

const { prune, PRUNE_BATCH } = require('../../src/services/device-events.service');

beforeEach(() => jest.clearAllMocks());

const deleteCall = (n = 0) => {
  const [strings, ...values] = mockPrisma.$executeRaw.mock.calls[n];
  return { sql: strings.join('?'), values };
};

test('keeps each device\'s latest state event per lane, whatever its age', async () => {
  expect(await prune()).toBe(3);
  const sql = mockPrisma.$queryRaw.mock.calls[0][0].join('?');
  expect(sql).toMatch(/DISTINCT ON \("deviceId", split_part\("type", '\.', 1\)\)/);
  expect(sql).toMatch(/'ping\.%'.*'cloud\.%'/s);

  const del = deleteCall();
  expect(del.sql).toMatch(/DELETE FROM "DeviceEvent"/);
  expect(del.sql).toMatch(/"occurredAt" < \? AND "id" <> ALL\(\?::text\[\]\)/);
  const [cutoff, keep, limit] = del.values;
  expect(cutoff).toBeInstanceOf(Date);
  // One array parameter, not one bind per kept row.
  expect(keep).toEqual(['keep-ping', 'keep-cloud']);
  expect(limit).toBe(PRUNE_BATCH);
});

test('with no state events, it prunes by age alone', async () => {
  mockPrisma.$queryRaw.mockResolvedValueOnce([]);
  await prune();
  expect(deleteCall().values[1]).toEqual([]);
});

test('deletes in batches until one comes back short', async () => {
  mockPrisma.$executeRaw
    .mockResolvedValueOnce(PRUNE_BATCH)
    .mockResolvedValueOnce(PRUNE_BATCH)
    .mockResolvedValueOnce(17);
  expect(await prune()).toBe(2 * PRUNE_BATCH + 17);
  expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(3);
});
