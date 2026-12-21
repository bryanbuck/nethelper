/**
 * Cloud API call ledger: every HTTP call a cloud provider makes, per
 * integration (BaseCloudProvider.sendRateLimited records them), for System
 * Status's Cloud integrations card.
 *
 * Also the last quota a reply reported (x-ratelimit-*), for display only.
 * Nothing holds calls on it: Central has answered "0 of 1700 left" on one
 * API and 200 on another in the same second (2026-12-01).
 *
 * In memory, single instance; starts over when the server restarts.
 */

const BUCKET_MS = 60 * 1000;
const WINDOW_MS = 60 * 60 * 1000;

const OUTCOMES = ['ok', 'rate-limited', 'error'];

function header(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function intHeader(headers, ...names) {
  for (const name of names) {
    const raw = header(headers, name);
    if (raw === undefined || raw === null || raw === '') continue;
    const value = Number(String(raw).split(',')[0]);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

/**
 * The quota a reply reports: x-ratelimit-* (Central) or the IETF draft's
 * ratelimit-*. `reset` is seconds from now. Null when the reply names none.
 */
function parseQuota(headers, now = Date.now()) {
  const limit = intHeader(headers, 'x-ratelimit-limit', 'ratelimit-limit');
  const remaining = intHeader(headers, 'x-ratelimit-remaining', 'ratelimit-remaining');
  const reset = intHeader(headers, 'x-ratelimit-reset', 'ratelimit-reset');
  if (limit === null && remaining === null) return null;
  return {
    limit,
    remaining,
    // A reset this large is an epoch time, not a delay.
    resetAt: reset === null ? null : new Date(reset > 1e9 ? reset * 1000 : now + reset * 1000).toISOString(),
    observedAt: new Date(now).toISOString(),
  };
}

/**
 * When a 429 reply says the quota comes back: Retry-After (seconds or an HTTP
 * date), else x-ratelimit-reset once remaining is 0. Milliseconds from now,
 * or null when the reply doesn't say.
 */
function waitFromReply(headers, now = Date.now()) {
  const retryAfter = header(headers, 'retry-after');
  if (retryAfter !== undefined && retryAfter !== null && retryAfter !== '') {
    const seconds = Number(retryAfter);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - now;
    if (Number.isFinite(ms)) return Math.max(0, Math.ceil(ms));
  }
  const quota = parseQuota(headers, now);
  if (quota && quota.remaining === 0 && quota.resetAt) {
    return Math.max(0, Date.parse(quota.resetAt) - now);
  }
  return null;
}

function emptyBucket(at) {
  return { at, calls: 0, ok: 0, 'rate-limited': 0, error: 0, ms: 0, timed: 0, contexts: {} };
}

class CloudApiStats {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.entries = new Map();
    this.listeners = [];
  }

  /**
   * Hear every recorded call (the hourly rollups, system-rollup.service.js).
   * A listener's error never reaches the caller. Returns the unsubscribe.
   */
  onRecord(fn) {
    this.listeners.push(fn);
    return () => { this.listeners = this.listeners.filter((l) => l !== fn); };
  }

  entry(integration) {
    const id = integration?.id ?? null;
    let entry = this.entries.get(id);
    if (!entry) {
      entry = {
        integrationId: id,
        name: integration?.name || null,
        provider: integration?.provider || null,
        since: new Date(this.now()).toISOString(),
        buckets: [],
        total: { calls: 0, errors: 0 },
        lastCallAt: null,
        lastSuccessAt: null,
        lastError: null,
        quota: null,
      };
      this.entries.set(id, entry);
    }
    if (integration?.name) entry.name = integration.name;
    if (integration?.provider) entry.provider = integration.provider;
    return entry;
  }

  bucket(entry, now) {
    const at = Math.floor(now / BUCKET_MS) * BUCKET_MS;
    let last = entry.buckets[entry.buckets.length - 1];
    if (!last || last.at !== at) {
      last = emptyBucket(at);
      entry.buckets.push(last);
    }
    while (entry.buckets.length && entry.buckets[0].at <= now - WINDOW_MS) entry.buckets.shift();
    return last;
  }

  /** One call. `outcome`: ok | rate-limited | error. */
  record(integration, { context = 'api_call', outcome, status = null, durationMs = null, headers = null, message = null }) {
    if (!OUTCOMES.includes(outcome)) return;
    const now = this.now();
    const entry = this.entry(integration);
    const bucket = this.bucket(entry, now);
    bucket.calls += 1;
    bucket[outcome] += 1;
    if (durationMs !== null) {
      bucket.ms += durationMs;
      bucket.timed += 1;
    }
    const ctx = bucket.contexts[context] || (bucket.contexts[context] = { calls: 0, errors: 0 });
    ctx.calls += 1;
    if (outcome !== 'ok') ctx.errors += 1;

    entry.total.calls += 1;
    if (outcome !== 'ok') entry.total.errors += 1;
    const iso = new Date(now).toISOString();
    entry.lastCallAt = iso;
    if (outcome === 'ok') entry.lastSuccessAt = iso;
    else entry.lastError = { at: iso, context, status, message: message ? String(message).slice(0, 300) : null };

    const quota = parseQuota(headers, now);
    if (quota) entry.quota = quota;

    for (const listener of this.listeners) {
      try {
        listener({ integrationId: entry.integrationId, name: entry.name, provider: entry.provider, outcome, durationMs, at: now });
      } catch { /* a listener never breaks the call */ }
    }
  }

  forget(integrationId) {
    this.entries.delete(integrationId ?? null);
  }

  /** One integration's last hour, or null when it has made no call. */
  summary(integrationId) {
    const entry = this.entries.get(integrationId ?? null);
    if (!entry) return null;
    const now = this.now();
    const buckets = entry.buckets.filter((b) => b.at > now - WINDOW_MS);
    const hour = { calls: 0, ok: 0, rateLimited: 0, errors: 0, avgMs: null };
    let ms = 0;
    let timed = 0;
    const contexts = {};
    for (const b of buckets) {
      hour.calls += b.calls;
      hour.ok += b.ok;
      hour.rateLimited += b['rate-limited'];
      hour.errors += b.error;
      ms += b.ms;
      timed += b.timed;
      for (const [name, c] of Object.entries(b.contexts)) {
        const sum = contexts[name] || (contexts[name] = { context: name, calls: 0, errors: 0 });
        sum.calls += c.calls;
        sum.errors += c.errors;
      }
    }
    if (timed) hour.avgMs = Math.round(ms / timed);
    // One point per minute for the last hour, gaps as zero (no calls).
    const start = Math.floor(now / BUCKET_MS) * BUCKET_MS - WINDOW_MS + BUCKET_MS;
    const byAt = new Map(buckets.map((b) => [b.at, b]));
    const perMinute = [];
    for (let at = start; at <= now; at += BUCKET_MS) {
      const b = byAt.get(at);
      perMinute.push({
        at: new Date(at).toISOString(),
        calls: b ? b.calls : 0,
        failed: b ? b['rate-limited'] + b.error : 0,
      });
    }
    return {
      integrationId: entry.integrationId,
      name: entry.name,
      provider: entry.provider,
      since: entry.since,
      hour,
      perMinute,
      contexts: Object.values(contexts).sort((a, b) => b.calls - a.calls),
      total: { ...entry.total },
      lastCallAt: entry.lastCallAt,
      lastSuccessAt: entry.lastSuccessAt,
      lastError: entry.lastError,
      quota: entry.quota,
    };
  }

  /** Every integration that has made a call since the server started. */
  stats() {
    return [...this.entries.keys()].map((id) => this.summary(id));
  }

  reset() {
    this.entries.clear();
  }
}

const stats = new CloudApiStats();
module.exports = stats;
module.exports.CloudApiStats = CloudApiStats;
module.exports.parseQuota = parseQuota;
module.exports.waitFromReply = waitFromReply;
