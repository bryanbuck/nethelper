/**
 * Service checks (constants/checks.js): CRUD, the scheduler and the status
 * rules. A check is a host and port (host null = its device's address) with
 * per-type params; probes.js runs it.
 *
 * Scheduling: the Bull `checks` sweep (jobs/checks.job.js) calls sweep()
 * every CHECK_SWEEP_INTERVAL. The sweep only picks the checks that are due
 * and hands them to an in-process limiter (CHECK_CONCURRENCY at a time), so
 * a target that takes its whole timeout never holds up the sweep or the
 * others. A check already running (a Run now, or the last sweep's) is not
 * started twice. In memory, single instance, like the ping monitor.
 *
 * Status: up/degraded at once; down only after failuresToDown failed runs in
 * a row (before that it keeps its last status). Each change is a CheckEvent.
 * A check whose status is down raises `check.failed` on every run (repeats
 * are no-ops); a TLS check whose certificate is close to expiry raises
 * `check.cert-expiring`. Both only while alertWhenFailing is on.
 *
 * Scope (decided 2026-12-20): a check belongs to a watched device or stands
 * alone; network gear is refused for now (the model keeps deviceId open for
 * it). One check per watched device may decide the device's status
 * (`decidesStatus`, device-status.js).
 */

const net = require('net');
const { isDeepStrictEqual } = require('util');
const { Prisma } = require('@prisma/client');
const { getPrisma } = require('../../config/database');
const logger = require('../../utils/logger');
const alertService = require('../alert.service');
const { isNetworkGear } = require('../../utils/device-platform');
const deviceStatus = require('./device-status');
const checkRollup = require('./check-rollup.service');
const ownNetwork = require('../own-network.service');
const { runProbe, statusMatcher, oneLine } = require('./probes');
const { protectParams, maskParams, revealParams, isStored } = require('./check-secrets');
const {
  CHECK_TYPES, CHECK_TYPE_IDS, CHECK_STATUSES, CHECK_INTERVALS, DEFAULT_INTERVAL, MAX_TIMEOUT_SECONDS,
  DEFAULT_TIMEOUT_SECONDS, MAX_FAILURES_TO_DOWN, DEFAULT_FAILURES_TO_DOWN, DNS_RECORD_TYPES, HTTP_SCHEMES, HTTP_AUTH_TYPES,
  PARAM_DEFAULTS, CHECK_FAILED_RULE, CERT_EXPIRING_RULE, CHECK_ALERT_DELAYS,
} = require('../../constants/checks');

const RUN_STATS_JOB = 'checks';
// POST /checks/bulk: what it can do, and how many checks at once.
const BULK_ACTIONS = ['pause', 'resume', 'alerts-on', 'alerts-off', 'run', 'delete'];
const MAX_BULK = 500;
const MAX_CHECKS = 2000;
const EMIT_DELAY_MS = 1000;
const EVENTS_SHOWN = 50;

const DEVICE_SELECT = {
  id: true, name: true, type: true, ipAddress: true, category: true,
};
const INCLUDE = { device: { select: DEVICE_SELECT } };

class CheckError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

const positiveInt = (value, fallback) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

const hasControlChars = (value) => [...String(value ?? '')].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*\.?$/i;

function text(value, field, { max = 255, required = false } = {}) {
  if (value == null || value === '') {
    if (required) throw new CheckError(`${field} is required`);
    return '';
  }
  if (typeof value !== 'string') throw new CheckError(`${field} must be text`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new CheckError(`${field} is required`);
  if (trimmed.length > max) throw new CheckError(`${field} is longer than ${max} characters`);
  if (hasControlChars(trimmed)) throw new CheckError(`${field} contains a line break or control character`);
  return trimmed;
}

function bool(value, field, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new CheckError(`${field} must be true or false`);
  return value;
}

function intIn(value, field, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new CheckError(`${field} must be a whole number from ${min} to ${max}`);
  return n;
}

// An HTTP header name (RFC 9110 token); a few the request itself owns are refused.
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
const RESERVED_HEADERS = ['host', 'content-length', 'transfer-encoding', 'connection', 'user-agent'];
const MAX_SECRET = 4096;

/**
 * A secret as typed (not trimmed: a password may end in a space). '' when absent.
 * A stored one (an update that leaves params out) is ciphertext, longer than what
 * was typed, so the limits don't apply. protectParams() never takes a ciphertext
 * from a client.
 */
function secretText(value, field, max = MAX_SECRET) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string') throw new CheckError(`${field} must be text`);
  if (isStored(value)) return value;
  if (value.length > max) throw new CheckError(`${field} is longer than ${max} characters`);
  if (hasControlChars(value)) throw new CheckError(`${field} contains a line break or control character`);
  return value;
}

/** What the type's secret is called in messages, when it needs one. */
function secretLabel(type, params) {
  if (type === 'radius') return 'Shared secret';
  if (type !== 'http') return null;
  return { basic: 'Password', bearer: 'Token', header: 'Header value' }[params.authType] || null;
}

/** A host as stored: an IP (brackets stripped) or a DNS name; '' = the device's address. */
function normalizeHost(value) {
  const host = text(value, 'Host', { max: 253 }).replace(/^\[|\]$/g, '');
  if (!host) return '';
  if (net.isIP(host) || HOSTNAME.test(host)) return host.toLowerCase();
  throw new CheckError(`"${host}" is not an IP address or host name`);
}

/** Known params for the type, checked, defaults filled. Anything else is dropped. */
function normalizeParams(type, input = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new CheckError('params must be an object');
  const defaults = PARAM_DEFAULTS[type];
  const out = { ...defaults };
  const get = (key) => (input[key] === undefined ? defaults[key] : input[key]);
  switch (type) {
    case 'http': {
      out.scheme = get('scheme');
      if (!HTTP_SCHEMES.includes(out.scheme)) throw new CheckError(`Scheme must be ${HTTP_SCHEMES.join(' or ')}`);
      out.path = text(get('path'), 'Path', { max: 1024 }) || '/';
      if (!out.path.startsWith('/')) out.path = `/${out.path}`;
      if (/\s/.test(out.path)) throw new CheckError('Path must not contain spaces (encode them as %20)');
      out.expectStatus = text(get('expectStatus'), 'Expected status', { max: 100 }) || '200-399';
      try {
        statusMatcher(out.expectStatus);
      } catch (error) {
        throw new CheckError(`Expected status: ${error.message}`);
      }
      out.keyword = text(get('keyword'), 'Page contains', { max: 255 });
      out.maxResponseMs = get('maxResponseMs') == null || get('maxResponseMs') === ''
        ? null : intIn(get('maxResponseMs'), 'Slow above (ms)', 1, 60000, null);
      out.followRedirects = bool(get('followRedirects'), 'Follow redirects', false);
      out.ignoreTlsErrors = bool(get('ignoreTlsErrors'), 'Ignore certificate errors', false);
      out.authType = get('authType') || 'none';
      if (!HTTP_AUTH_TYPES.includes(out.authType)) throw new CheckError(`Sign-in must be one of ${HTTP_AUTH_TYPES.join(', ')}`);
      out.authUser = out.authType === 'basic' ? text(get('authUser'), 'User name', { max: 255, required: true }) : '';
      out.authHeader = '';
      if (out.authType === 'header') {
        out.authHeader = text(get('authHeader'), 'Header name', { max: 100, required: true });
        if (!HEADER_NAME.test(out.authHeader)) throw new CheckError(`"${out.authHeader}" is not a header name`);
        if (RESERVED_HEADERS.includes(out.authHeader.toLowerCase())) throw new CheckError(`The ${out.authHeader} header can't be set here`);
      }
      out.authSecret = out.authType === 'none' ? '' : secretText(get('authSecret'), secretLabel('http', out));
      break;
    }
    case 'radius':
      out.secret = secretText(get('secret'), 'Shared secret', 128);
      break;
    case 'tls': {
      const name = text(get('serverName'), 'Server name', { max: 253 });
      if (name && !HOSTNAME.test(name)) throw new CheckError(`"${name}" is not a host name`);
      out.serverName = name.toLowerCase();
      out.warnDays = intIn(get('warnDays'), 'Warn days before expiry', 0, 365, 21);
      out.requireTrusted = bool(get('requireTrusted'), 'Require a trusted certificate', false);
      break;
    }
    case 'dns': {
      out.name = text(get('name'), 'Name to look up', { max: 253, required: true }).toLowerCase();
      if (!HOSTNAME.test(out.name) && !net.isIP(out.name)) throw new CheckError(`"${out.name}" is not a name to look up`);
      out.recordType = get('recordType');
      if (!DNS_RECORD_TYPES.includes(out.recordType)) throw new CheckError(`Record type must be one of ${DNS_RECORD_TYPES.join(', ')}`);
      out.expect = text(get('expect'), 'Expected answer', { max: 255 });
      break;
    }
    case 'banner':
      out.expect = text(get('expect'), 'Greeting contains', { max: 255 });
      break;
    case 'ntp':
      out.maxOffsetMs = intIn(get('maxOffsetMs'), 'Allowed offset (ms)', 1, 600000, 1000);
      break;
    default:
      break;
  }
  return out;
}

/** The port a check uses when none is given. */
function defaultPort(type, params) {
  if (type === 'http') return params.scheme === 'http' ? 80 : 443;
  return CHECK_TYPES[type]?.defaultPort ?? null;
}

/** Public shape: the row, its device, and the host it actually checks. */
function toPublic(row) {
  if (!row) return row;
  const { createdById: _createdById, ...rest } = row;
  return { ...rest, params: maskParams(row.type, row.params), target: row.host || row.device?.ipAddress || null };
}

/** Minimal FIFO limiter: at most `limit` tasks in flight. */
class Limiter {
  constructor(limit) {
    this.limit = limit;
    this.active = 0;
    this.waiting = [];
  }

  run(task) {
    return new Promise((resolve, reject) => {
      const start = () => {
        this.active += 1;
        Promise.resolve().then(task).then(resolve, reject).finally(() => {
          this.active -= 1;
          const next = this.waiting.shift();
          if (next) next();
        });
      };
      if (this.active < this.limit) start();
      else this.waiting.push(start);
    });
  }

  get pending() {
    return this.waiting.length;
  }
}

class CheckService {
  constructor({ concurrency = positiveInt(process.env.CHECK_CONCURRENCY, 10), allowLocal = false } = {}) {
    this.limiter = new Limiter(concurrency);
    this.running = new Set();
    this.allowLocal = allowLocal;
    this.toEmit = new Map();
    this.emitTimer = null;
    this.lastSweep = null;
  }

  // --- reads ---------------------------------------------------------------

  async list({
    deviceId, status, type, q,
  } = {}) {
    const where = {};
    if (deviceId === 'none') where.deviceId = null;
    else if (deviceId) where.deviceId = deviceId;
    if (status) where.status = { in: String(status).split(',').filter((s) => CHECK_STATUSES.includes(s)) };
    if (type) where.type = { in: String(type).split(',').filter((t) => CHECK_TYPE_IDS.includes(t)) };
    if (q) {
      const term = String(q).trim().slice(0, 100);
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { host: { contains: term, mode: 'insensitive' } },
        { device: { name: { contains: term, mode: 'insensitive' } } },
      ];
    }
    const prisma = getPrisma();
    const [rows, counts] = await Promise.all([
      prisma.serviceCheck.findMany({
        where, include: INCLUDE, orderBy: [{ name: 'asc' }], take: MAX_CHECKS,
      }),
      prisma.serviceCheck.groupBy({ by: ['status'], where: deviceId ? { deviceId: where.deviceId } : {}, _count: { _all: true } }),
    ]);
    const summary = Object.fromEntries(CHECK_STATUSES.map((s) => [s, 0]));
    for (const c of counts) summary[c.status] = (summary[c.status] || 0) + c._count._all;
    summary.total = Object.values(summary).reduce((a, b) => a + b, 0);
    return { checks: rows.map(toPublic), summary };
  }

  async get(id) {
    const prisma = getPrisma();
    const row = await prisma.serviceCheck.findUnique({ where: { id }, include: INCLUDE });
    if (!row) throw new CheckError('Check not found', 404);
    const events = await prisma.checkEvent.findMany({
      where: { checkId: id }, orderBy: { occurredAt: 'desc' }, take: EVENTS_SHOWN,
    });
    return { ...toPublic(row), events };
  }

  /** Hourly results and latency of one check (the details chart). */
  async history(id, { range } = {}) {
    const row = await getPrisma().serviceCheck.findUnique({ where: { id }, select: { id: true } });
    if (!row) throw new CheckError('Check not found', 404);
    try {
      return await checkRollup.history(id, { range });
    } catch (error) {
      if (error instanceof checkRollup.CheckHistoryError) throw new CheckError(error.message);
      throw error;
    }
  }

  /** Per device: { total, failing } for the given ids (device tables, Overview chip). */
  async countsByDevice(deviceIds) {
    if (!deviceIds?.length) return {};
    const rows = await getPrisma().serviceCheck.groupBy({
      by: ['deviceId', 'status'], where: { deviceId: { in: deviceIds } }, _count: { _all: true },
    });
    const out = {};
    for (const r of rows) {
      const entry = out[r.deviceId] || (out[r.deviceId] = { total: 0, failing: 0 });
      entry.total += r._count._all;
      if (r.status === 'down' || r.status === 'degraded') entry.failing += r._count._all;
    }
    return out;
  }

  // --- writes --------------------------------------------------------------

  /**
   * Check and complete a create/update body. `current` is the stored row on
   * update (unspecified fields keep its values). `secretsFrom` is the row a
   * masked secret may be kept from (default `current`; Test passes the check
   * being edited).
   */
  async normalize(input = {}, current = null, { secretsFrom = current } = {}) {
    const pick = (key, fallback) => (input[key] === undefined ? (current ? current[key] : fallback) : input[key]);
    const type = pick('type');
    if (!CHECK_TYPE_IDS.includes(type)) throw new CheckError(`Type must be one of ${CHECK_TYPE_IDS.join(', ')}`);
    const name = text(pick('name'), 'Name', { max: 100, required: true });

    let deviceId = pick('deviceId', null) || null;
    let device = null;
    if (deviceId) {
      if (typeof deviceId !== 'string') throw new CheckError('deviceId must be a device id');
      device = await getPrisma().device.findUnique({ where: { id: deviceId }, select: DEVICE_SELECT }).catch(() => null);
      if (!device) throw new CheckError('That device does not exist');
      // One already attached stays editable when its device becomes network gear.
      if (isNetworkGear(device) && device.id !== current?.deviceId) {
        throw new CheckError('Checks are for watched devices for now. Attach it to a watched device, or give a host and leave the device empty.');
      }
      deviceId = device.id;
    }
    const host = normalizeHost(pick('host', ''));
    if (!host && !deviceId) throw new CheckError('Give a host, or attach the check to a device to use its address');

    // A changed type starts from that type's defaults.
    const typeChanged = current && current.type !== type;
    let params = normalizeParams(type, input.params === undefined ? (typeChanged ? {} : current?.params || {}) : input.params);
    const portInput = input.port === undefined ? (typeChanged ? undefined : current?.port) : input.port;
    const port = intIn(portInput, 'Port', 1, 65535, defaultPort(type, params));
    if (!port) throw new CheckError('Port is required for this check type');

    // The type's secret: encrypted, or kept while the check goes to the same place.
    const label = secretLabel(type, params);
    if (label) {
      const secured = protectParams({
        type, deviceId, host: host || null, port, params,
      }, secretsFrom);
      if (secured.missing) {
        throw new CheckError(secured.targetChanged
          ? `The check now goes somewhere else: enter the ${label.toLowerCase()} again`
          : `${label} is required`);
      }
      params = secured.params;
    }

    const intervalSeconds = Number(pick('intervalSeconds', DEFAULT_INTERVAL));
    if (!CHECK_INTERVALS.includes(intervalSeconds)) throw new CheckError(`Interval must be one of ${CHECK_INTERVALS.join(', ')} seconds`);
    const timeoutSeconds = intIn(pick('timeoutSeconds', DEFAULT_TIMEOUT_SECONDS), 'Timeout', 1, MAX_TIMEOUT_SECONDS, DEFAULT_TIMEOUT_SECONDS);
    if (timeoutSeconds >= intervalSeconds) throw new CheckError('Timeout must be shorter than the interval');
    const failuresToDown = intIn(pick('failuresToDown', DEFAULT_FAILURES_TO_DOWN), 'Failures before down', 1, MAX_FAILURES_TO_DOWN, DEFAULT_FAILURES_TO_DOWN);
    const enabled = bool(pick('enabled', true), 'enabled', true);
    const alertWhenFailing = bool(pick('alertWhenFailing', true), 'alertWhenFailing', true);
    const alertDelaySeconds = pick('alertDelaySeconds', null);
    if (alertDelaySeconds !== null && !CHECK_ALERT_DELAYS.includes(alertDelaySeconds)) {
      throw new CheckError(`alertDelaySeconds must be null or one of ${CHECK_ALERT_DELAYS.join(', ')}`);
    }
    // A check whose device was deleted keeps the flag, with nothing left to decide:
    // it goes on the next edit rather than refusing one that is about something else.
    const decidesStatus = bool(deviceId ? pick('decidesStatus', false) : input.decidesStatus, 'decidesStatus', false);
    if (decidesStatus && !deviceId) throw new CheckError('Only a check on a watched device can decide the device\'s status');
    if (decidesStatus) {
      const other = await getPrisma().serviceCheck.findFirst({
        where: { deviceId, decidesStatus: true, ...(current && { id: { not: current.id } }) },
        select: { name: true },
      });
      if (other) throw new CheckError(`The check "${other.name}" already decides this device's status. Turn that off on it first.`, 409);
    }

    return {
      data: {
        name, type, deviceId, host: host || null, port, params, intervalSeconds, timeoutSeconds, failuresToDown, enabled, alertWhenFailing, alertDelaySeconds, decidesStatus,
      },
      device,
    };
  }

  async create(input, user) {
    const { data } = await this.normalize(input);
    const row = await getPrisma().serviceCheck.create({
      data: {
        ...data, status: data.enabled ? 'unknown' : 'paused', createdById: user?.id || null,
      },
      include: INCLUDE,
    });
    logger.info(`Check "${row.name}" (${row.type}) created by ${user?.email || 'unknown'}`);
    if (row.decidesStatus) await deviceStatus.syncDevice(row.deviceId);
    if (row.enabled) this.schedule(row);
    return toPublic(row);
  }

  async update(id, input) {
    const prisma = getPrisma();
    const current = await prisma.serviceCheck.findUnique({ where: { id } });
    if (!current) throw new CheckError('Check not found', 404);
    const { data } = await this.normalize(input, current);
    // PostgreSQL JSONB can return the same parameters in a different key order.
    const targetChanged = ['type', 'host', 'port', 'deviceId'].some((k) => data[k] !== current[k])
      || !isDeepStrictEqual(data.params, current.params);
    const patch = { ...data };
    if (!data.enabled) Object.assign(patch, { status: 'paused', failures: 0 });
    else if (!current.enabled || targetChanged) {
      // A resumed or retargeted check starts over: the old result is not about what it checks now.
      Object.assign(patch, {
        status: 'unknown', failures: 0, lastCheckedAt: null, lastResult: null, lastLatencyMs: null, lastData: Prisma.DbNull,
      });
    }
    const row = await prisma.serviceCheck.update({ where: { id }, data: patch, include: INCLUDE });
    if (patch.status && patch.status !== current.status) {
      await this.recordEvent(row, patch.status, current.status, patch.status === 'paused' ? 'Turned off' : 'Settings changed');
    }
    if (!row.enabled || !row.alertWhenFailing || targetChanged) await this.clearAlerts(row);
    else if (current.deviceId !== row.deviceId) await this.clearAlerts(current);
    if (current.decidesStatus || row.decidesStatus) {
      await deviceStatus.syncDevice(current.deviceId);
      if (row.deviceId !== current.deviceId) await deviceStatus.syncDevice(row.deviceId);
    }
    if (row.enabled && (patch.status === 'unknown')) this.schedule(row);
    this.queueEmit(row);
    return toPublic(row);
  }

  async remove(id) {
    const prisma = getPrisma();
    const row = await prisma.serviceCheck.findUnique({ where: { id } });
    if (!row) throw new CheckError('Check not found', 404);
    await prisma.serviceCheck.delete({ where: { id } });
    checkRollup.forget([id]);
    await this.clearAlerts(row);
    if (row.decidesStatus) await deviceStatus.syncDevice(row.deviceId);
    this.emit('checks:removed', { ids: [id] });
    return { id };
  }

  /**
   * One action on several checks (the /checks table's selection). Each goes
   * through update()/remove(), so events, alerts and the deciding check's
   * device status follow as for a single edit. Run starts the enabled ones
   * without waiting (their results arrive over checks:updated).
   * @returns {{ action, done: number, skipped: Array<{ id, reason }> }}
   */
  async bulk(ids, action) {
    if (!BULK_ACTIONS.includes(action)) throw new CheckError(`action must be one of ${BULK_ACTIONS.join(', ')}`);
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string')) throw new CheckError('ids must be a list of check ids');
    if (ids.length > MAX_BULK) throw new CheckError(`At most ${MAX_BULK} checks at once`);
    const unique = [...new Set(ids)];
    const rows = await getPrisma().serviceCheck.findMany({ where: { id: { in: unique } }, include: INCLUDE });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const skipped = [];
    let done = 0;
    const patch = {
      pause: { enabled: false }, resume: { enabled: true }, 'alerts-on': { alertWhenFailing: true }, 'alerts-off': { alertWhenFailing: false },
    }[action];
    for (const id of unique) {
      const row = byId.get(id);
      if (!row) {
        skipped.push({ id, reason: 'Not found' });
        continue;
      }
      try {
        if (action === 'delete') {
          await this.remove(id);
        } else if (action === 'run') {
          if (!row.enabled) {
            skipped.push({ id, reason: 'Turned off' });
            continue;
          }
          if (this.running.has(id)) {
            skipped.push({ id, reason: 'Already running' });
            continue;
          }
          this.schedule(row);
        } else {
          const key = Object.keys(patch)[0];
          if (row[key] === patch[key]) {
            skipped.push({ id, reason: 'No change' });
            continue;
          }
          await this.update(id, patch);
        }
        done += 1;
      } catch (error) {
        if (!(error instanceof CheckError)) throw error;
        skipped.push({ id, reason: error.message });
      }
    }
    logger.info(`Checks bulk ${action}: ${done} done, ${skipped.length} skipped`);
    return { action, done, skipped };
  }

  /** Run an unsaved check once (the form's Test button). Saves nothing. */
  async test(input) {
    // Editing a saved check: its stored secret may stand in for a masked one.
    const { id, ...body } = input || {};
    const saved = typeof id === 'string' && id ? await getPrisma().serviceCheck.findUnique({ where: { id } }) : null;
    // A test decides nothing, so it needn't be the device's only deciding check.
    const { data, device } = await this.normalize({ ...body, decidesStatus: false }, null, { secretsFrom: saved });
    const result = await this.probe({ ...data, device });
    return { ...result, target: data.host || device?.ipAddress || null };
  }

  /** Run a saved check now and return it updated. */
  async runNow(id) {
    const row = await getPrisma().serviceCheck.findUnique({ where: { id }, include: INCLUDE });
    if (!row) throw new CheckError('Check not found', 404);
    if (!row.enabled) throw new CheckError('The check is turned off', 409);
    if (this.running.has(id)) throw new CheckError('The check is already running', 409);
    if (await ownNetwork.recheck()) throw new CheckError('The NetHelper server has no network connection, so it can\'t run checks now', 503);
    await this.runOne(row);
    return this.get(id);
  }

  // --- scheduling ----------------------------------------------------------

  /** The sweep: start every due check that isn't running. Returns counts. */
  async sweep(now = Date.now()) {
    const rows = await getPrisma().serviceCheck.findMany({ where: { enabled: true }, include: INCLUDE, take: MAX_CHECKS });
    // Without a network every check would fail, whatever its target does.
    const paused = ownNetwork.isLost() && await ownNetwork.recheck();
    const due = paused ? [] : rows
      .filter((r) => !this.running.has(r.id))
      .filter((r) => !r.lastCheckedAt || now - new Date(r.lastCheckedAt).getTime() >= r.intervalSeconds * 1000 - 2000)
      .sort((a, b) => (a.lastCheckedAt ? new Date(a.lastCheckedAt).getTime() : 0) - (b.lastCheckedAt ? new Date(b.lastCheckedAt).getTime() : 0));
    for (const row of due) this.schedule(row);
    this.lastSweep = {
      at: new Date(now).toISOString(), enabled: rows.length, started: due.length, running: this.running.size, waiting: this.limiter.pending,
    };
    return { total: rows.length, started: due.length };
  }

  /** Start a check through the limiter without waiting for it. */
  schedule(row) {
    if (this.running.has(row.id)) return;
    this.running.add(row.id);
    this.limiter.run(() => this.execute(row)).catch((error) => {
      logger.warn(`Check ${row.id} failed to run: ${error.message}`);
    });
  }

  async runOne(row) {
    this.running.add(row.id);
    return this.execute(row);
  }

  async execute(row) {
    try {
      // Fresh row: it may have been edited, turned off or deleted while waiting.
      const current = await getPrisma().serviceCheck.findUnique({ where: { id: row.id }, include: INCLUDE });
      if (!current || !current.enabled) return null;
      const result = await this.probe(current);
      // Lost since the sweep: a failure now is NetHelper's, not the target's.
      if (result.outcome === 'down' && await ownNetwork.recheck()) return null;
      return await this.apply(current, result);
    } finally {
      this.running.delete(row.id);
    }
  }

  probe(check) {
    const host = check.host || check.device?.ipAddress || null;
    if (!host) {
      const message = check.deviceId ? 'No address to check: the device has no IP address' : 'No address to check: its device was deleted';
      return Promise.resolve({
        outcome: 'down', latencyMs: null, message, data: {},
      });
    }
    let params;
    try {
      params = revealParams(check.type, check.params || {});
    } catch {
      return Promise.resolve({
        outcome: 'down', latencyMs: null, message: 'The stored secret can\'t be read (was ENCRYPTION_KEY changed without npm run key:rotate?); enter it again', data: {},
      });
    }
    return runProbe({
      type: check.type, host, port: check.port, params, timeoutMs: check.timeoutSeconds * 1000,
    }, { allowLocal: this.allowLocal });
  }

  /** Pure status rule: the next { status, failures } after a result. */
  static nextState(check, outcome) {
    if (outcome !== 'down') return { status: outcome, failures: 0 };
    const failures = (check.failures || 0) + 1;
    if (failures >= (check.failuresToDown || 1)) return { status: 'down', failures };
    return { status: ['unknown', 'paused'].includes(check.status) ? 'unknown' : check.status, failures };
  }

  async apply(check, result, at = new Date()) {
    const { status, failures } = CheckService.nextState(check, result.outcome);
    const changed = status !== check.status;
    const message = oneLine(result.message, 300);
    // Guarded on updatedAt: an edit made while the probe ran wins.
    const { count } = await getPrisma().serviceCheck.updateMany({
      where: { id: check.id, updatedAt: check.updatedAt, enabled: true },
      data: {
        status,
        failures,
        lastCheckedAt: at,
        lastLatencyMs: Number.isFinite(result.latencyMs) ? result.latencyMs : null,
        lastResult: message,
        lastData: result.data && Object.keys(result.data).length ? result.data : Prisma.DbNull,
        ...(changed && { lastChangedAt: at }),
      },
    });
    if (!count) return null;
    checkRollup.record(check.id, result, at);
    const row = {
      ...check, status, failures, lastCheckedAt: at, lastLatencyMs: result.latencyMs ?? null, lastResult: message, lastData: result.data || null, ...(changed && { lastChangedAt: at }),
    };
    if (changed) {
      await this.recordEvent(row, status, check.status, message, result.latencyMs);
      logger.info(`Check "${check.name}" ${check.status} -> ${status}: ${message}`);
    }
    await this.reportAlerts(check, row, result);
    if (row.decidesStatus && row.deviceId) await deviceStatus.syncDevice(row.deviceId, { check: row });
    this.queueEmit(row);
    return row;
  }

  async recordEvent(check, status, previous, message, latencyMs = null) {
    try {
      await getPrisma().checkEvent.create({
        data: {
          checkId: check.id, deviceId: check.deviceId || null, status, previous: previous || null, message: message ? oneLine(message, 300) : null, latencyMs: Number.isFinite(latencyMs) ? latencyMs : null,
        },
      });
    } catch (error) {
      logger.warn(`Check event for ${check.id} not recorded: ${error.message}`);
    }
  }

  subject(check) {
    return { subjectKey: `check:${check.id}`, deviceId: check.deviceId || undefined };
  }

  async reportAlerts(previous, row, result) {
    const subject = this.subject(row);
    const typeLabel = CHECK_TYPES[row.type]?.label || row.type;
    const where = row.host || row.device?.ipAddress || '';
    if (row.status === 'down' && row.alertWhenFailing) {
      await alertService.raise(CHECK_FAILED_RULE, {
        ...subject,
        title: `${row.name} is failing`,
        message: `${typeLabel} check of ${where}${row.port ? `:${row.port}` : ''}: ${row.lastResult}`,
        data: {
          checkId: row.id, type: row.type, host: where, port: row.port, failures: row.failures,
        },
      }, { bump: false, settleSeconds: row.alertDelaySeconds });
    } else if (previous.status === 'down' || previous.failures >= (previous.failuresToDown || 1)) {
      await alertService.clear(CHECK_FAILED_RULE, subject);
    }
    if (row.type !== 'tls') return;
    const expiring = Boolean(result.data?.expiring);
    if (expiring && row.alertWhenFailing) {
      await alertService.raise(CERT_EXPIRING_RULE, {
        ...subject,
        title: `Certificate for ${row.name} expires soon`,
        message: `${result.message} (${where}${row.port ? `:${row.port}` : ''}, valid to ${result.data.validTo?.slice(0, 10) || 'unknown'}).`,
        data: {
          checkId: row.id, daysLeft: result.data.daysLeft, validTo: result.data.validTo, subject: result.data.subject,
        },
      }, { bump: false });
      return;
    }
    // Only a certificate that was read says the old one is gone: a failed
    // handshake says nothing about it. The run before may have been such a
    // failure (no certificate in its lastData), so that one clears too.
    const wasRead = (data) => Number.isFinite(data?.daysLeft);
    if (wasRead(result.data) && (previous.lastData?.expiring || !wasRead(previous.lastData))) {
      await alertService.clear(CERT_EXPIRING_RULE, subject);
    }
  }

  async clearAlerts(check) {
    const subject = this.subject(check);
    await alertService.clear(CHECK_FAILED_RULE, subject);
    await alertService.clear(CERT_EXPIRING_RULE, subject);
  }

  // --- realtime --------------------------------------------------------------

  /** Batch per-run changes into one `checks:updated` a second. */
  queueEmit(row) {
    this.toEmit.set(row.id, toPublic(row));
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      const checks = [...this.toEmit.values()];
      this.toEmit.clear();
      if (checks.length) this.emit('checks:updated', { checks });
    }, EMIT_DELAY_MS);
    this.emitTimer.unref?.();
  }

  emit(event, payload) {
    try {
      const { getIO } = require('../../websocket/socket.handler'); // eslint-disable-line global-require
      getIO().emit(event, payload);
    } catch (error) {
      logger.debug(`checks: could not emit ${event}: ${error.message}`);
    }
  }

  /** System Status: what the scheduler is doing. */
  stats() {
    return {
      running: this.running.size, waiting: this.limiter.pending, concurrency: this.limiter.limit, lastSweep: this.lastSweep,
    };
  }
}

const service = new CheckService();
module.exports = service;
module.exports.CheckService = CheckService;
module.exports.CheckError = CheckError;
module.exports.Limiter = Limiter;
module.exports.normalizeParams = normalizeParams;
module.exports.normalizeHost = normalizeHost;
module.exports.RUN_STATS_JOB = RUN_STATS_JOB;
module.exports.BULK_ACTIONS = BULK_ACTIONS;
