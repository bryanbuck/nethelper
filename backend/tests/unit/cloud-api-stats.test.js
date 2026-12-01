const { CloudApiStats, parseQuota, waitFromReply } = require('../../src/services/cloud-providers/api-stats');
const { integrationHealth, HEALTH_STATES } = require('../../src/services/cloud-providers/integration-health');

const integration = { id: 'int-1', name: 'Home Network', provider: 'aruba_central' };

describe('cloud API call ledger', () => {
  let now;
  let stats;
  beforeEach(() => {
    now = Date.parse('2026-11-30T12:00:30Z');
    stats = new CloudApiStats({ now: () => now });
  });

  test('keeps an hour of calls in minute buckets', () => {
    stats.record(integration, { context: 'device_list', outcome: 'ok', durationMs: 100 });
    now += 30 * 60 * 1000;
    stats.record(integration, { context: 'alarms', outcome: 'rate-limited', status: 429, durationMs: 50 });
    let summary = stats.summary('int-1');
    expect(summary.hour).toEqual({ calls: 2, ok: 1, rateLimited: 1, errors: 0, avgMs: 75 });
    expect(summary.contexts[0]).toEqual({ context: 'device_list', calls: 1, errors: 0 });
    expect(summary.perMinute).toHaveLength(60);
    expect(summary.perMinute.reduce((sum, p) => sum + p.calls, 0)).toBe(2);
    expect(summary.lastError).toMatchObject({ context: 'alarms', status: 429 });

    now += 45 * 60 * 1000;
    summary = stats.summary('int-1');
    expect(summary.hour.calls).toBe(1); // the first call aged out
    expect(summary.total).toEqual({ calls: 2, errors: 1 });
  });

  test('reads Central\'s quota headers', () => {
    const at = Date.parse('2026-12-01T05:15:03Z');
    expect(parseQuota({ 'x-ratelimit-limit': '1700', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1163' }, at))
      .toEqual({ limit: 1700, remaining: 0, resetAt: '2026-12-01T05:34:26.000Z', observedAt: '2026-12-01T05:15:03.000Z' });
    expect(parseQuota({ 'content-type': 'application/json' })).toBeNull();
    expect(waitFromReply({ 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '1700', 'x-ratelimit-reset': '60' }, at)).toBe(60000);
    expect(waitFromReply({ 'x-ratelimit-remaining': '5', 'x-ratelimit-limit': '1700', 'x-ratelimit-reset': '60' }, at)).toBeNull();
    expect(waitFromReply({ 'Retry-After': '3' }, at)).toBe(3000);
  });
});

describe('integration health', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  const api = (over = {}) => ({
    hour: { calls: 10, ok: 10, rateLimited: 0, errors: 0 },
    lastCallAt: '2026-11-30T11:59:00Z',
    lastSuccessAt: '2026-11-30T11:59:00Z',
    lastError: null,
    quota: null,
    ...over,
  });

  test('worst condition wins', () => {
    expect(integrationHealth({ isActive: false, api: api(), now }).state).toBe('inactive');
    expect(integrationHealth({ isActive: true, api: api({ lastError: { at: '2026-11-30T11:59:30Z', status: 429, message: 'Too Many Requests' } }), now }).state)
      .toBe('rate-limited');
    expect(integrationHealth({ isActive: true, api: api({ lastError: { at: '2026-11-30T11:59:30Z', message: 'down' } }), now }))
      .toEqual({ state: 'failing', reason: 'down' });
    expect(integrationHealth({ isActive: true, api: api(), syncAlert: { title: 'Device sync failed for Home' }, now }).state).toBe('failing');
    expect(integrationHealth({ isActive: true, api: api({ hour: { calls: 10, ok: 8, rateLimited: 2, errors: 0 } }), now }).reason)
      .toBe('2 rate-limited in the last hour');
    expect(integrationHealth({ isActive: true, api: api({ quota: { limit: 1700, remaining: 100, resetAt: '2026-11-30T12:30:00Z' } }), now }).state)
      .toBe('degraded');
    expect(integrationHealth({ isActive: true, api: null, now }).state).toBe('idle');
    expect(integrationHealth({ isActive: true, api: api(), now }).state).toBe('ok');
  });

  test('every verdict is a known state', () => {
    expect(HEALTH_STATES).toEqual(['failing', 'rate-limited', 'degraded', 'idle', 'ok', 'inactive']);
  });
});
