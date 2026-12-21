/**
 * services/checks/check-rollup.service.js: hourly tallies per check, the
 * write's SQL, history over stored and unwritten hours, and the prune.
 */
const mockPrisma = {
  $executeRaw: jest.fn(async () => 1),
  checkHour: { findMany: jest.fn(async () => []) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const {
  CheckRollupService, totalsOf, availabilityOf, pointOf,
} = require('../../src/services/checks/check-rollup.service');

const H = 3600 * 1000;
const at = (iso) => new Date(iso);
let rollup;
beforeEach(() => {
  jest.clearAllMocks();
  rollup = new CheckRollupService();
});

test('record(): outcomes counted; a failed run\'s time is not a latency', () => {
  rollup.record('c1', { outcome: 'up', latencyMs: 20 }, at('2026-12-21T10:05:00Z'));
  rollup.record('c1', { outcome: 'degraded', latencyMs: 800 }, at('2026-12-21T10:30:00Z'));
  rollup.record('c1', { outcome: 'down', latencyMs: 10000 }, at('2026-12-21T10:45:00Z'));
  rollup.record('c1', { outcome: 'unknown' }, at('2026-12-21T10:50:00Z'));
  rollup.record('c1', { outcome: 'up', latencyMs: 30 }, at('2026-12-21T11:01:00Z'));
  const [ten, eleven] = rollup.pending().sort((a, b) => a.hour - b.hour);
  expect(ten).toMatchObject({
    runs: 3, up: 1, degraded: 1, down: 1, latencyMin: 20, latencyMax: 800, latencySum: 820, latencyCount: 2,
  });
  expect(eleven).toMatchObject({ runs: 1, up: 1 });
});

test('flush() writes one INSERT ... ON CONFLICT adding counts, skipping deleted checks', async () => {
  rollup.record('c1', { outcome: 'up', latencyMs: 20 }, at('2026-12-21T10:05:00Z'));
  await rollup.flush();
  const sql = mockPrisma.$executeRaw.mock.calls[0][0].join('?');
  expect(sql).toMatch(/INSERT INTO "CheckHour"/);
  expect(sql).toMatch(/WHERE EXISTS \(SELECT 1 FROM "ServiceCheck"/);
  expect(sql).toMatch(/"runs" = "CheckHour"."runs" \+ EXCLUDED."runs"/);
  expect(rollup.pending()).toHaveLength(0);
});

test('forget() drops a deleted check\'s tallies', () => {
  rollup.record('c1', { outcome: 'up', latencyMs: 20 });
  rollup.record('c2', { outcome: 'up', latencyMs: 20 });
  rollup.forget(['c1']);
  expect(rollup.pending().map((t) => t.checkId)).toEqual(['c2']);
});

test('history(): stored rows plus the unwritten hour, totals and availability', async () => {
  const now = at('2026-12-21T12:30:00Z').getTime();
  mockPrisma.checkHour.findMany.mockResolvedValueOnce([
    {
      checkId: 'c1', hour: at('2026-12-21T11:00:00Z'), runs: 60, up: 58, degraded: 0, down: 2, latencyMin: 10, latencyMax: 50, latencySum: 1160, latencyCount: 58,
    },
  ]);
  rollup.record('c1', { outcome: 'up', latencyMs: 40 }, at('2026-12-21T11:59:00Z'));
  rollup.record('c1', { outcome: 'up', latencyMs: 30 }, at('2026-12-21T12:10:00Z'));
  const h = await rollup.history('c1', { range: '24h' }, now);
  expect(h.points.map((p) => [p.at, p.runs])).toEqual([['2026-12-21T11:00:00.000Z', 61], ['2026-12-21T12:00:00.000Z', 1]]);
  expect(h.points[0]).toMatchObject({ minMs: 10, maxMs: 50, avgMs: 20 });
  expect(h.totals).toMatchObject({ runs: 62, down: 2, availabilityPct: 96.8 });
  await expect(rollup.history('c1', { range: '1y' }, now)).rejects.toThrow(/range must be/);
});

test('pure helpers', () => {
  expect(availabilityOf({ runs: 0, down: 0 })).toBeNull();
  expect(availabilityOf({ runs: 4, down: 1 })).toBe(75);
  expect(pointOf({
    hour: 0, runs: 2, up: 2, degraded: 0, down: 0, latencyMin: null, latencyMax: null, latencySum: 0, latencyCount: 0,
  }).avgMs).toBeNull();
  expect(totalsOf([])).toMatchObject({ runs: 0, availabilityPct: null, avgMs: null });
});

test('prune() deletes in ctid batches past the retention', async () => {
  mockPrisma.$executeRaw.mockResolvedValueOnce(3);
  expect(await rollup.prune(new Date('2026-12-21T00:00:00Z'))).toEqual({ checkHours: 3 });
  expect(mockPrisma.$executeRaw.mock.calls[0][0].join('?')).toMatch(/DELETE FROM "CheckHour" WHERE ctid IN/);
  expect(H).toBe(3600000);
});
