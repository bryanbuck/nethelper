/**
 * services/housekeeping.service: work that never finished is marked failed,
 * failed backups and old discovery scans are deleted, and one failing step
 * leaves the others running.
 */
jest.mock('../../src/utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() }));

const many = (count = 0) => jest.fn(async () => ({ count }));
const mockPrisma = {
  configBackup: { updateMany: many(1), deleteMany: many(4) },
  scopeBackup: { updateMany: many(), deleteMany: many(2) },
  execution: { updateMany: many(3) },
  discoveryScan: { updateMany: many(1), deleteMany: many(5), findFirst: jest.fn(async () => ({ id: 'newest' })) },
  auditLog: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async ({ where }) => ({ count: where.id.in.length })) },
  checkEvent: { deleteMany: many(6) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
const mockPingRollup = { prune: jest.fn(async () => ({ pingHours: 7 })) };
jest.mock('../../src/services/ping-rollup.service', () => mockPingRollup);
const mockStatusRecorder = { prune: jest.fn(async () => ({ statusDays: 9 })) };
jest.mock('../../src/services/reports/status-recorder.service', () => mockStatusRecorder);
const mockReports = { saveMonth: jest.fn(async () => ({ saved: 1, dropped: 0 })) };
jest.mock('../../src/services/reports', () => mockReports);

const { HousekeepingService, STALE_RUN_MS, INTERRUPTED } = require('../../src/services/housekeeping.service');

const DAY = 24 * 3600 * 1000;
const NOW = new Date('2026-11-13T12:00:00Z');
let service;

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.BACKUP_FAILED_RETENTION_DAYS;
  delete process.env.DISCOVERY_SCAN_RETENTION_DAYS;
  delete process.env.AUDIT_TOOL_CALL_RETENTION_DAYS;
  mockPrisma.auditLog.findMany.mockResolvedValue([]);
  service = new HousekeepingService();
});

test('work still pending or running a day after it began is marked failed', async () => {
  expect(await service.failInterrupted(NOW)).toEqual({ backups: 1, scopes: 0, runs: 3, scans: 1 });
  const stale = { status: { in: ['pending', 'running'] }, createdAt: { lt: new Date(NOW.getTime() - STALE_RUN_MS) } };
  expect(mockPrisma.configBackup.updateMany).toHaveBeenCalledWith({ where: stale, data: { status: 'failed', error: INTERRUPTED } });
  expect(mockPrisma.scopeBackup.updateMany).toHaveBeenCalledWith({ where: stale, data: { status: 'failed', error: INTERRUPTED } });
  // By its last update: a run approved days after it was created is still going.
  const staleRun = { status: stale.status, updatedAt: stale.createdAt };
  expect(mockPrisma.execution.updateMany).toHaveBeenCalledWith({ where: staleRun, data: { status: 'failed', error: INTERRUPTED, completedAt: NOW } });
  expect(mockPrisma.discoveryScan.updateMany).toHaveBeenCalledWith({ where: stale, data: { status: 'failed', error: INTERRUPTED, completedAt: NOW } });
});

test('failed backups go after the retention, successful ones are never touched', async () => {
  process.env.BACKUP_FAILED_RETENTION_DAYS = '30';
  expect(await service.pruneFailedBackups(NOW)).toEqual({ backups: 4, scopes: 2 });
  const where = { status: 'failed', createdAt: { lt: new Date(NOW.getTime() - 30 * DAY) } };
  expect(mockPrisma.configBackup.deleteMany).toHaveBeenCalledWith({ where });
  expect(mockPrisma.scopeBackup.deleteMany).toHaveBeenCalledWith({ where });
});

test('old discovery scans go, the newest finished one stays whatever its age', async () => {
  expect(await service.pruneDiscoveryScans(NOW)).toEqual({ scans: 5 });
  expect(mockPrisma.discoveryScan.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { status: 'completed' }, orderBy: { createdAt: 'desc' } }));
  expect(mockPrisma.discoveryScan.deleteMany).toHaveBeenCalledWith({
    where: {
      status: { in: ['completed', 'failed', 'cancelled'] },
      createdAt: { lt: new Date(NOW.getTime() - 90 * DAY) },
      id: { not: 'newest' },
    },
  });

  mockPrisma.discoveryScan.findFirst.mockResolvedValueOnce(null);
  await service.pruneDiscoveryScans(NOW);
  expect(mockPrisma.discoveryScan.deleteMany.mock.calls[1][0].where.id).toBeUndefined();
});

test('a failing step is reported and the others still run', async () => {
  mockPrisma.configBackup.deleteMany.mockRejectedValueOnce(new Error('db said no'));
  const result = await service.run(NOW);
  expect(result.failedBackups).toEqual({ error: 'db said no' });
  expect(result.interrupted).toMatchObject({ runs: 3 });
  expect(result.discovery).toEqual({ scans: 5 });
  expect(service.lastRun.at).toBe(NOW.toISOString());
});

test('MCP tool-call audit rows go after the retention, in batches; token rows stay', async () => {
  process.env.AUDIT_TOOL_CALL_RETENTION_DAYS = '30';
  const batch = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `r${from + i}` }));
  mockPrisma.auditLog.findMany.mockResolvedValueOnce(batch(5000)).mockResolvedValueOnce(batch(12, 5000));
  expect(await service.pruneToolCallAudit(NOW)).toEqual({ toolCalls: 5012 });
  expect(mockPrisma.auditLog.findMany).toHaveBeenCalledTimes(2);
  expect(mockPrisma.auditLog.findMany.mock.calls[0][0].where).toEqual({
    action: 'ai.tool-call', createdAt: { lt: new Date(NOW.getTime() - 30 * DAY) },
  });
  expect(mockPrisma.auditLog.deleteMany).toHaveBeenCalledTimes(2);
});

test('the daily run includes the audit prune', async () => {
  mockPrisma.auditLog.findMany.mockResolvedValueOnce([{ id: 'a' }]);
  const result = await service.run(NOW);
  expect(result.audit).toEqual({ toolCalls: 1 });
});

it('prunes the hourly ping history as its own step', async () => {
  const result = await service.run(NOW);
  expect(mockPingRollup.prune).toHaveBeenCalledWith(NOW);
  expect(result.pingHistory).toEqual({ pingHours: 7 });
});

test('daily status rows go as their own step', async () => {
  const result = await service.run(NOW);
  expect(mockStatusRecorder.prune).toHaveBeenCalledWith(NOW);
  expect(result.statusHistory).toEqual({ statusDays: 9 });
  expect(result.monthlySummary).toEqual({ saved: 1, dropped: 0 });
  expect(mockReports.saveMonth.mock.invocationCallOrder[0]).toBeLessThan(mockStatusRecorder.prune.mock.invocationCallOrder[0]);
});

test('service check status changes go after their retention', async () => {
  const result = await service.run(NOW);
  expect(result.checkEvents).toEqual({ checkEvents: 6 });
  const cutoff = mockPrisma.checkEvent.deleteMany.mock.calls.at(-1)[0].where.occurredAt.lt;
  expect(NOW.getTime() - cutoff.getTime()).toBe(90 * 24 * 60 * 60 * 1000);
});
