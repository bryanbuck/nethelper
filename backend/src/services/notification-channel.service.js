/**
 * Alert notification channels: where alerts go besides the app (email
 * recipients or a webhook such as a Slack or Teams incoming webhook).
 *
 * Listens to the alert service's in-process 'opened' and 'resolved' events
 * (the same ones automation triggers use: a bump is neither) and queues one
 * delivery job per matching channel on the Bull `notification` queue
 * (jobs/notification.job.js), which retries with backoff. A channel matches
 * when it is enabled, the alert's severity is at least its minSeverity, and
 * its rules list names the alert's rule (empty = every built-in rule;
 * automation.raised only when named).
 *
 * Channels with cloudAlarms on also deliver the clouds' own alarms (the
 * cloud-alarm mirror's 'raised' and 'cleared' events): severity at least
 * minSeverity, and the alarm's name or type in cloudAlarmNames (empty = any;
 * compared ignoring case, spaces, dashes and underscores, so "Port flap"
 * matches Central's "Port Flap" and Mist's port_flap). The alarm is still the
 * cloud's: NetHelper never acks or clears it there.
 *
 * Bursts become digests: a channel sends its first BURST_LIMIT (5)
 * notifications in a minute one by one; past that it holds what arrives
 * (alerts and cloud alarms alike) and sends one digest a minute until a
 * minute passes with nothing held. An alert that opens and resolves while
 * held is in neither list. Held in memory (single instance): a restart
 * mid-burst drops what was held.
 *
 * NetHelper's own conditions (rules with deliverDirect: stalled or slow jobs,
 * disk, event loop, database connections, live capacity, an overdue app
 * backup) skip the queue: they are the alerts most likely to be true while
 * Redis is down, so they are sent from this process with the same three
 * attempts and backoff (deliverNow). A digest holding one goes the same way.
 * A restart mid-retry drops it.
 *
 * When the mail server or webhook can't be reached at all (no network, no DNS,
 * nothing listening), often the very outage the alerts are about, what fails its last
 * attempt is held (hold()) for up to HOLD_MAX_MS and tried again every few
 * minutes, then sent as one digest. Only when the connection never opened: a
 * timeout or an error answer may mean it arrived, and repeating it for a day
 * would not do. In memory too, but a clean shutdown hands it to the queue.
 *
 * A failed delivery is recorded on the channel and logged, never raised as an
 * alert (that could loop). Webhook URLs and header values are secrets:
 * field-encrypted at rest, never returned, and a blank or masked value on
 * update keeps the stored one. Channels are cached in memory and the cache
 * is dropped on every write (single instance, like the alert service).
 */

const { getPrisma } = require('../config/database');
const alertService = require('./alert.service');
const cloudAlarmService = require('./cloud-alarm.service');
const notifier = require('./notification.service');
const { formatAlert, formatCloudAlarm, formatDigest, ruleLabel } = require('./notification.service');
const encryption = require('../utils/encryption');
const { sameDestination } = require('../utils/url-destination');
const { withTimeout } = require('../utils/with-timeout');
const { ALERT_RULES, SEVERITIES, DIRECT_DELIVERY_RULES } = require('../constants/alert-rules');
const logger = require('../utils/logger');

const TYPES = ['email', 'webhook'];
const SECRET_MASK = '***';
const MAX_RECIPIENTS = 20;
const MAX_HEADERS = 10;
const MAX_ALARM_NAMES = 50;
// Offered in the channel dialog before either cloud has raised them here.
const KNOWN_ALARM_NAMES = [
  { provider: 'aruba_central', name: 'Port Flap' },
  { provider: 'juniper_mist', name: 'Port flap' },
  // Meraki assurance alert titles from the examples in Cisco's API spec
  // (v1.76); the real titles are among what first contact must confirm.
  { provider: 'cisco_meraki', name: 'CRC errors detected' },
  { provider: 'cisco_meraki', name: 'Low power mode' },
];
const CACHE_TTL_MS = 60 * 1000;
const JOB_OPTIONS = { attempts: 3, backoff: { type: 'exponential', delay: 10000 }, removeOnComplete: 100, removeOnFail: 100 };
// Per channel: this many deliveries per window go out one by one; the rest
// of a burst is held and sent as one digest per window.
const BURST_LIMIT = 5;
const BURST_WINDOW_MS = 60 * 1000;
// A digest names this many of its alerts (the webhook's `alerts` array); the counts cover all.
const DIGEST_MAX_ALERTS = 100;
// Notifications whose destination can't be reached: how long they are kept,
// the most per channel, and the waits between tries (the last one repeats).
const HOLD_MAX_MS = 24 * 3600 * 1000;
const HOLD_MAX_JOBS = 500;
const HOLD_RETRY_MS = [1, 2, 5, 10].map((minutes) => minutes * 60 * 1000);
const HOLD_SHUTDOWN_DELAY_MS = 60 * 1000;
const ENDS = { resolved: 'opened', cleared: 'raised' };
// Held notifications that must not wait for the queue (see deliverNow).
const direct = (items) => items.some((item) => item.alert && DIRECT_DELIVERY_RULES.has(item.alert.rule));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,64}$/;

const rank = (severity) => SEVERITIES.indexOf(severity);

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

/** A channel takes this alert: enabled, severe enough, and its rule is selected. */
function channelMatches(channel, alert) {
  if (!channel.enabled) return false;
  if (rank(alert.severity) < rank(channel.minSeverity)) return false;
  const rules = channel.rules || [];
  if (!rules.length) return alert.rule !== 'automation.raised';
  return rules.includes(alert.rule);
}

// "Port Flap", "port_flap" and "port-flap" are one name.
const alarmKey = (name) => String(name || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');

/** A channel takes this cloud alarm: enabled, opted in, severe enough, and named (or no names). */
function channelTakesCloudAlarm(channel, alarm) {
  if (!channel.enabled || !channel.cloudAlarms) return false;
  if (rank(alarm.severity) < rank(channel.minSeverity)) return false;
  const names = (channel.cloudAlarmNames || []).map(alarmKey);
  if (!names.length) return true;
  return names.includes(alarmKey(alarm.name)) || names.includes(alarmKey(alarm.type));
}

/** What a notification says about the alert, frozen when it is queued. */
function alertSnapshot(alert) {
  return {
    id: alert.id,
    rule: alert.rule,
    severity: alert.severity,
    title: alert.title,
    message: alert.message,
    device: alert.device ? { id: alert.device.id, name: alert.device.name } : null,
    port: alert.port || null,
    occurrences: alert.occurrences ?? 1,
    firstSeenAt: alert.firstSeenAt,
    resolvedAt: alert.resolvedAt || null,
  };
}

/** One held notification as a digest lists it. */
function digestEntry({ event, alert, cloudAlarm }) {
  if (cloudAlarm) {
    const where = cloudAlarm.device?.name ? ` on ${cloudAlarm.device.name}` : cloudAlarm.siteName ? ` at ${cloudAlarm.siteName}` : '';
    return {
      kind: 'cloud-alarm',
      event,
      id: cloudAlarm.id || cloudAlarm.externalId || null,
      label: cloudAlarm.name,
      severity: cloudAlarm.severity,
      title: `${cloudAlarm.name}${where}`,
      device: cloudAlarm.device || null,
      at: (event === 'cleared' && cloudAlarm.clearedAt) || cloudAlarm.raisedAt || null,
    };
  }
  return {
    kind: 'alert',
    event,
    id: alert.id,
    label: ruleLabel(alert.rule),
    severity: alert.severity,
    title: alert.title,
    device: alert.device || null,
    at: (event === 'resolved' && alert.resolvedAt) || alert.firstSeenAt || null,
  };
}

/** What a digest job carries: counts for everything held, the first DIGEST_MAX_ALERTS entries. */
function buildDigest(items, from, to) {
  const entries = items.map(digestEntry);
  const counts = new Map();
  for (const entry of entries) {
    const key = `${entry.label}|${entry.event}`;
    const row = counts.get(key) || { label: entry.label, event: entry.event, count: 0 };
    row.count += 1;
    counts.set(key, row);
  }
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    total: entries.length,
    counts: [...counts.values()].sort((a, b) => b.count - a.count),
    alerts: entries.slice(0, DIGEST_MAX_ALERTS),
  };
}

/**
 * Several held jobs, digests among them, as the data of one job.
 * @param {Array<{ at: number, job: Object }>} held - oldest first
 */
function combineHeld(held, now) {
  if (held.length === 1) return held[0].job;
  const digests = held.map(({ at, job }) => job.digest || buildDigest([job], at, at));
  const counts = new Map();
  for (const row of digests.flatMap((d) => d.counts)) {
    const key = `${row.label}|${row.event}`;
    counts.set(key, { ...row, count: (counts.get(key)?.count || 0) + row.count });
  }
  return {
    digest: {
      from: digests.map((d) => d.from).sort()[0],
      to: new Date(now).toISOString(),
      total: digests.reduce((sum, d) => sum + d.total, 0),
      counts: [...counts.values()].sort((a, b) => b.count - a.count),
      alerts: digests.flatMap((d) => d.alerts).slice(0, DIGEST_MAX_ALERTS),
      delayed: true,
    },
  };
}

/** "https://hooks.slack.com/…": enough to recognise a webhook, without its secret path. */
function urlHint(url) {
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.host}/…`;
}

class NotificationChannelService {
  constructor() {
    this.cache = null;
    // channelId -> { start, sent, held: [], timer, holdUntil } (see take()).
    this.bursts = new Map();
    // Retry timers of direct deliveries (deliverNow), cleared by stop().
    this.retries = new Set();
    // channelId -> { items: [{ at, job }], tries, timer, sending } (see hold()).
    this.outbox = new Map();
    this.now = () => Date.now();
    this.onOpened = (alert) => this.dispatch('opened', alert);
    this.onResolved = (alert) => this.dispatch('resolved', alert);
    this.onAlarmRaised = (alarm) => this.dispatchCloudAlarm('raised', alarm);
    this.onAlarmCleared = (alarm) => this.dispatchCloudAlarm('cleared', alarm);
  }

  start() {
    alertService.on('opened', this.onOpened);
    alertService.on('resolved', this.onResolved);
    cloudAlarmService.events.on('raised', this.onAlarmRaised);
    cloudAlarmService.events.on('cleared', this.onAlarmCleared);
  }

  /** @returns {Promise<void>} once what was held is handed to the queue */
  stop() {
    alertService.off('opened', this.onOpened);
    alertService.off('resolved', this.onResolved);
    cloudAlarmService.events.off('raised', this.onAlarmRaised);
    cloudAlarmService.events.off('cleared', this.onAlarmCleared);
    for (const burst of this.bursts.values()) clearTimeout(burst.timer);
    this.bursts.clear();
    for (const timer of this.retries) clearTimeout(timer);
    this.retries.clear();
    const outbox = [...this.outbox];
    this.outbox.clear();
    for (const [, entry] of outbox) clearTimeout(entry.timer);
    return this.handOver(outbox);
  }

  /** Shutdown: Redis keeps what was held, and the next start tries it. Never throws. */
  async handOver(outbox) {
    for (const [channelId, { items }] of outbox) {
      try {
        const data = { channelId, ...combineHeld(items, this.now()), heldSince: items[0].at };
        await withTimeout(Promise.resolve(this.queue().add('deliver', data, { ...JOB_OPTIONS, delay: HOLD_SHUTDOWN_DELAY_MS })), 2000, 'the queue');
      } catch (error) {
        logger.warn(`${items.length} held notification(s) dropped at shutdown: ${error.message}`);
      }
    }
  }

  /**
   * Keep a job whose destination can't be reached. A later delivery through
   * the channel that works sends it too, before the next try is due.
   */
  hold(channel, job, since = this.now()) {
    let entry = this.outbox.get(channel.id);
    if (!entry) {
      entry = { items: [], tries: 0, timer: null, sending: false };
      this.outbox.set(channel.id, entry);
      logger.warn(`Notifications for channel "${channel.name}" are held until it can be reached (at most ${HOLD_MAX_MS / 3600000} hours)`);
    }
    entry.items.push({ at: since, job });
    if (entry.items.length > HOLD_MAX_JOBS) entry.items.shift();
    this.scheduleHeld(channel.id, entry);
  }

  scheduleHeld(channelId, entry) {
    if (entry.timer || entry.sending) return;
    const delay = HOLD_RETRY_MS[Math.min(entry.tries, HOLD_RETRY_MS.length - 1)];
    entry.timer = setTimeout(() => {
      entry.timer = null;
      this.sendHeld(channelId);
    }, delay);
    entry.timer.unref?.();
  }

  /** Try what a channel holds, as one message. Never throws. */
  async sendHeld(channelId) {
    const entry = this.outbox.get(channelId);
    if (!entry || entry.sending) return;
    clearTimeout(entry.timer);
    entry.timer = null;
    entry.sending = true;
    let batch = [];
    let keep = false;
    try {
      const fresh = entry.items.filter((i) => this.now() - i.at < HOLD_MAX_MS);
      if (fresh.length < entry.items.length) logger.warn(`${entry.items.length - fresh.length} notification(s) dropped: their destination could not be reached for ${HOLD_MAX_MS / 3600000} hours`);
      entry.items = fresh;
      batch = [...fresh];
      const channel = batch.length ? await getPrisma().notificationChannel.findUnique({ where: { id: channelId } }) : null;
      if (channel?.enabled) {
        const { event, alert, cloudAlarm, digest } = combineHeld(batch, this.now());
        try {
          await this.send(channel, event, alert, cloudAlarm, digest);
          await this.recordDelivery(channelId, 'success', null);
          logger.info(`Notification channel "${channel.name}" can be reached again: ${batch.length} held notification(s) sent`);
        } catch (error) {
          keep = Boolean(error.unreachable);
          if (!keep) {
            logger.warn(`Notification channel "${channel.name}" failed, ${batch.length} held notification(s) dropped: ${error.message}`);
            await this.recordDelivery(channelId, 'failed', error.message);
          }
        }
      }
    } catch (error) {
      keep = true; // the channel couldn't be read
      logger.debug(`Held notifications not tried: ${error.message}`);
    } finally {
      entry.sending = false;
      entry.tries += 1;
      if (!keep) entry.items = entry.items.filter((i) => !batch.includes(i));
      // stop() may have taken the outbox meanwhile.
      if (this.outbox.get(channelId) === entry) {
        if (entry.items.length) this.scheduleHeld(channelId, entry);
        else this.outbox.delete(channelId);
      }
    }
  }

  queue() {
    const { getQueue } = require('../config/bull');
    return getQueue('notification');
  }

  /** Hand one delivery job on: the queue, or this process for NetHelper's own conditions. */
  async post(job, items) {
    if (direct(items)) {
      this.deliverNow(job);
      return;
    }
    await this.queue().add('deliver', job, JOB_OPTIONS);
  }

  /**
   * Deliver without the queue, retrying like JOB_OPTIONS (3 attempts, 10 s
   * then 20 s apart). Returns at once; the outcome is recorded on the channel
   * by deliver(). Never throws.
   */
  deliverNow(job, attempt = 1) {
    const attempts = JOB_OPTIONS.attempts;
    this.deliver(job, { finalAttempt: attempt >= attempts }).catch((error) => {
      if (attempt >= attempts) return;
      logger.debug(`Direct notification attempt ${attempt} failed, retrying: ${error.message}`);
      const timer = setTimeout(() => {
        this.retries.delete(timer);
        this.deliverNow(job, attempt + 1);
      }, JOB_OPTIONS.backoff.delay * 2 ** (attempt - 1));
      timer.unref?.();
      this.retries.add(timer);
    });
  }

  /**
   * One notification for one channel: queue it now, or hold it for the
   * channel's next digest. `item` is `{ event, alert }` or `{ event, cloudAlarm }`.
   * @returns {'queued'|'held'|'cancelled'}
   */
  async take(channelId, item) {
    const now = this.now();
    let burst = this.bursts.get(channelId);
    if (!burst) {
      burst = { start: now, sent: 0, held: [], timer: null, holdUntil: 0 };
      this.bursts.set(channelId, burst);
    }
    const holding = Boolean(burst.timer) || now < burst.holdUntil;
    if (!holding && now - burst.start >= BURST_WINDOW_MS) {
      burst.start = now;
      burst.sent = 0;
    }
    if (!holding && burst.sent < BURST_LIMIT) {
      burst.sent += 1;
      await this.post({ channelId, ...item }, [item]);
      return 'queued';
    }

    // It ended while its beginning was still held: say neither.
    const id = item.cloudAlarm ? (item.cloudAlarm.id || item.cloudAlarm.externalId) : item.alert.id;
    const begins = ENDS[item.event];
    if (begins && id) {
      const index = burst.held.findIndex((h) => h.event === begins && Boolean(h.cloudAlarm) === Boolean(item.cloudAlarm)
        && (h.cloudAlarm ? (h.cloudAlarm.id || h.cloudAlarm.externalId) : h.alert.id) === id);
      if (index >= 0) {
        burst.held.splice(index, 1);
        return 'cancelled';
      }
    }
    burst.held.push(item);
    if (!burst.timer) {
      const at = Math.max(burst.start + BURST_WINDOW_MS, burst.holdUntil);
      burst.timer = setTimeout(() => this.flush(channelId), Math.max(0, at - now));
      burst.timer.unref?.();
    }
    return 'held';
  }

  /** Send what a channel held as one digest (a single held one as itself). Never throws. */
  async flush(channelId) {
    const burst = this.bursts.get(channelId);
    if (!burst) return 0;
    clearTimeout(burst.timer);
    burst.timer = null;
    const now = this.now();
    const items = burst.held;
    burst.held = [];
    if (!items.length) {
      // Everything held ended before it was sent: the burst is over.
      this.bursts.delete(channelId);
      return 0;
    }
    const from = burst.start;
    // Still a burst for one more window: what arrives is held for the next digest.
    burst.start = now;
    burst.sent = 0;
    burst.holdUntil = now + BURST_WINDOW_MS;
    try {
      const data = items.length === 1 ? items[0] : { digest: buildDigest(items, from, now) };
      await this.post({ channelId, ...data }, items);
    } catch (error) {
      logger.warn(`Could not queue a notification digest (${items.length} held): ${error.message}`);
    }
    return items.length;
  }

  invalidate() {
    this.cache = null;
  }

  async enabledChannels() {
    if (!this.cache || Date.now() - this.cache.at > CACHE_TTL_MS) {
      const rows = await getPrisma().notificationChannel.findMany({ where: { enabled: true } });
      this.cache = { at: Date.now(), rows };
    }
    return this.cache.rows;
  }

  /** Queue one delivery per matching channel (or hold it for the channel's digest). Never throws (it runs inside an event listener). */
  async dispatch(event, alert) {
    try {
      const channels = (await this.enabledChannels()).filter((channel) => channelMatches(channel, alert));
      if (!channels.length) return 0;
      const snapshot = alertSnapshot(alert);
      await Promise.all(channels.map((channel) => this.take(channel.id, { event, alert: snapshot })));
      return channels.length;
    } catch (error) {
      logger.warn(`Could not queue notifications for alert ${alert?.id}: ${error.message}`);
      return 0;
    }
  }

  /** Queue one delivery per channel that takes this cloud alarm. Never throws. */
  async dispatchCloudAlarm(event, alarm) {
    try {
      const channels = (await this.enabledChannels()).filter((channel) => channelTakesCloudAlarm(channel, alarm));
      if (!channels.length) return 0;
      await Promise.all(channels.map((channel) => this.take(channel.id, { event, cloudAlarm: alarm })));
      return channels.length;
    } catch (error) {
      logger.warn(`Could not queue notifications for cloud alarm ${alarm?.externalId}: ${error.message}`);
      return 0;
    }
  }

  /** Send one notification (an alert, a cloud alarm, or a digest of both) through a channel row. Throws on failure. */
  async send(channel, event, alert, cloudAlarm = null, digest = null) {
    const { subject, text, payload } = digest
      ? formatDigest(digest)
      : cloudAlarm ? formatCloudAlarm(event, cloudAlarm) : formatAlert(event, alert);
    if (channel.type === 'email') {
      await notifier.sendEmail(channel.config.recipients || [], subject, text);
    } else if (channel.type === 'webhook') {
      const headers = Object.fromEntries(Object.entries(channel.config.headers || {})
        .map(([name, value]) => [name, encryption.decrypt(value)]));
      await notifier.postWebhook(encryption.decrypt(channel.config.url), headers, payload);
    } else {
      throw new Error(`Unknown channel type "${channel.type}"`);
    }
  }

  /**
   * The notification job's work: deliver, then record the outcome on the
   * channel. A failure is recorded only on the last attempt (earlier ones are
   * retried) and rethrown so Bull retries it. When the destination can't be
   * reached, the last attempt holds the notification instead (hold()), and so
   * does the first one while others are held already.
   */
  async deliver({ channelId, event, alert, cloudAlarm, digest, heldSince }, { finalAttempt = true } = {}) {
    const prisma = getPrisma();
    const channel = await prisma.notificationChannel.findUnique({ where: { id: channelId } });
    if (!channel || !channel.enabled) return { skipped: true };
    try {
      await this.send(channel, event, alert, cloudAlarm, digest);
    } catch (error) {
      if (error.unreachable && (finalAttempt || this.outbox.has(channelId))) {
        this.hold(channel, { event, alert, cloudAlarm, digest }, heldSince);
        await this.recordDelivery(channelId, 'failed', `${error.message} Held and tried again for up to ${HOLD_MAX_MS / 3600000} hours.`);
        return { held: true };
      }
      if (finalAttempt) {
        logger.warn(`Notification channel "${channel.name}" failed: ${error.message}`);
        await this.recordDelivery(channelId, 'failed', error.message);
      }
      throw error;
    }
    await this.recordDelivery(channelId, 'success', null);
    if (this.outbox.has(channelId)) this.sendHeld(channelId);
    return { delivered: true };
  }

  /**
   * An automation's notification step: send its own message through a
   * channel now (no queue, no retry: the step's result is the delivery) and
   * record the outcome on the channel. Throws when the channel is gone,
   * switched off, or the delivery fails. @returns the channel row
   */
  async sendMessage(channelId, { subject, text, payload }) {
    const channel = await getPrisma().notificationChannel.findUnique({ where: { id: channelId } });
    if (!channel) throw new Error('The notification channel no longer exists (Settings → Notifications)');
    if (!channel.enabled) throw new Error(`The notification channel "${channel.name}" is switched off`);
    try {
      if (channel.type === 'email') {
        await notifier.sendEmail(channel.config.recipients || [], subject, text);
      } else {
        const headers = Object.fromEntries(Object.entries(channel.config.headers || {})
          .map(([name, value]) => [name, encryption.decrypt(value)]));
        await notifier.postWebhook(encryption.decrypt(channel.config.url), headers, payload);
      }
    } catch (error) {
      await this.recordDelivery(channelId, 'failed', error.message);
      throw error;
    }
    await this.recordDelivery(channelId, 'success', null);
    return channel;
  }

  /** Channels an automation step can pick: no config, so operators may read it. */
  async names() {
    return getPrisma().notificationChannel.findMany({
      select: { id: true, name: true, type: true, enabled: true },
      orderBy: { name: 'asc' },
    });
  }

  async recordDelivery(channelId, status, error) {
    await getPrisma().notificationChannel.update({
      where: { id: channelId },
      data: { lastDeliveryAt: new Date(), lastDeliveryStatus: status, lastDeliveryError: error ? String(error).slice(0, 500) : null },
    }).catch((err) => logger.warn(`Could not record a notification delivery: ${err.message}`));
  }

  /** Send a sample notification now. Not retried, not recorded. @returns {{ success, error? }} */
  async test(channelId) {
    const channel = await getPrisma().notificationChannel.findUnique({ where: { id: channelId } });
    if (!channel) {
      const error = new Error('Notification channel not found');
      error.statusCode = 404;
      throw error;
    }
    const sample = {
      id: 'test',
      rule: 'device.offline',
      severity: 'critical',
      title: 'NetHelper test notification',
      message: `A test sent from Settings → Notifications for the channel "${channel.name}". No device is affected.`,
      device: null,
      firstSeenAt: new Date().toISOString(),
    };
    try {
      await this.send(channel, 'test', sample);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  // ---------------------------------------------------------------------
  // CRUD (admin only; routes in routes/settings.routes.js)
  // ---------------------------------------------------------------------

  /** A row as the API returns it: secrets replaced by hints and masks. */
  sanitize(channel) {
    const { config = {}, ...rest } = channel;
    const shown = channel.type === 'webhook'
      ? {
        url: config.url ? SECRET_MASK : null,
        urlHint: config.urlHint || null,
        insecure: Boolean(config.urlHint?.startsWith('http:')),
        headers: Object.fromEntries(Object.keys(config.headers || {}).map((name) => [name, SECRET_MASK])),
      }
      : { recipients: config.recipients || [] };
    return { ...rest, config: shown };
  }

  /** Validate and encrypt a config for storage; blank or masked secrets keep `existing`'s. */
  storedConfig(type, config = {}, existing = {}) {
    if (type === 'email') {
      const recipients = [...new Set((Array.isArray(config.recipients) ? config.recipients : [])
        .map((r) => String(r).trim().toLowerCase()).filter(Boolean))];
      if (!recipients.length) throw badRequest('Add at least one email recipient');
      if (recipients.length > MAX_RECIPIENTS) throw badRequest(`At most ${MAX_RECIPIENTS} recipients per channel`);
      const invalid = recipients.find((r) => r.length > 320 || !EMAIL_RE.test(r));
      if (invalid) throw badRequest(`"${invalid.slice(0, 80)}" is not an email address`);
      return { recipients };
    }

    const stored = {};
    let moved = false;
    const url = typeof config.url === 'string' ? config.url.trim() : '';
    if (!url || url === SECRET_MASK) {
      if (!existing.url) throw badRequest('The webhook URL is required');
      stored.url = existing.url;
      stored.urlHint = existing.urlHint;
    } else {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        throw badRequest('The webhook URL is not a valid URL');
      }
      if (!['http:', 'https:'].includes(parsed.protocol)) throw badRequest('The webhook URL must start with https:// (or http://)');
      stored.url = encryption.encrypt(url);
      stored.urlHint = urlHint(url);
      // Stored header values belong to the stored URL's server: a new one gets only typed values.
      let before = null;
      try {
        before = existing.url ? encryption.decrypt(existing.url) : null;
      } catch {
        before = null;
      }
      moved = !sameDestination(before, url);
    }

    const headers = config.headers && typeof config.headers === 'object' && !Array.isArray(config.headers) ? config.headers : {};
    const names = Object.keys(headers);
    if (names.length > MAX_HEADERS) throw badRequest(`At most ${MAX_HEADERS} headers`);
    stored.headers = {};
    for (const name of names) {
      if (!HEADER_NAME_RE.test(name)) throw badRequest(`"${name}" is not a valid header name`);
      const value = headers[name] == null ? '' : String(headers[name]);
      if (value === '' || value === SECRET_MASK) {
        if (existing.headers?.[name] === undefined) throw badRequest(`Header "${name}" needs a value`);
        if (moved) throw badRequest(`The webhook URL points to another server, so enter header "${name}" again`);
        stored.headers[name] = existing.headers[name];
      } else {
        stored.headers[name] = encryption.encrypt(value);
      }
    }
    return stored;
  }

  fields(data, existing = null) {
    const type = existing?.type || data.type;
    if (!TYPES.includes(type)) throw badRequest(`type must be one of: ${TYPES.join(', ')}`);
    const out = {};
    if (data.name !== undefined || !existing) {
      const name = String(data.name || '').trim();
      if (!name) throw badRequest('A name is required');
      out.name = name.slice(0, 100);
    }
    if (data.minSeverity !== undefined) {
      if (!SEVERITIES.includes(data.minSeverity)) throw badRequest(`minSeverity must be one of: ${SEVERITIES.join(', ')}`);
      out.minSeverity = data.minSeverity;
    }
    if (data.rules !== undefined) {
      if (!Array.isArray(data.rules)) throw badRequest('rules must be a list');
      const unknown = data.rules.find((rule) => !ALERT_RULES[rule]);
      if (unknown) throw badRequest(`Unknown alert rule "${unknown}"`);
      out.rules = [...new Set(data.rules)];
    }
    if (data.cloudAlarms !== undefined) out.cloudAlarms = Boolean(data.cloudAlarms);
    if (data.cloudAlarmNames !== undefined) {
      if (!Array.isArray(data.cloudAlarmNames)) throw badRequest('cloudAlarmNames must be a list');
      const names = [...new Set(data.cloudAlarmNames.map((n) => String(n).trim()).filter(Boolean))];
      if (names.length > MAX_ALARM_NAMES) throw badRequest(`At most ${MAX_ALARM_NAMES} cloud alarm names`);
      const long = names.find((n) => n.length > 100);
      if (long) throw badRequest(`"${long.slice(0, 40)}…" is too long for an alarm name`);
      out.cloudAlarmNames = names;
    }
    if (data.enabled !== undefined) out.enabled = Boolean(data.enabled);
    if (data.config !== undefined || !existing) out.config = this.storedConfig(type, data.config, existing?.config || {});
    return { type, ...out };
  }

  /**
   * Alarm names a channel can pick: the ones the clouds have raised here,
   * plus well-known ones not seen yet. [{ provider, name }], by name.
   */
  async cloudAlarmNames() {
    const seen = await getPrisma().cloudAlarm.findMany({
      distinct: ['provider', 'name'],
      select: { provider: true, name: true },
      orderBy: { name: 'asc' },
      take: 500,
    });
    const all = [...seen];
    for (const known of KNOWN_ALARM_NAMES) {
      if (!all.some((s) => s.provider === known.provider && alarmKey(s.name) === alarmKey(known.name))) all.push(known);
    }
    return all.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.provider.localeCompare(b.provider));
  }

  async list() {
    const rows = await getPrisma().notificationChannel.findMany({ orderBy: { name: 'asc' } });
    return rows.map((row) => this.sanitize(row));
  }

  async create(userId, data) {
    const { type, ...fields } = this.fields(data);
    const row = await getPrisma().notificationChannel.create({ data: { ...fields, type, userId } });
    this.invalidate();
    return this.sanitize(row);
  }

  async update(id, data) {
    const prisma = getPrisma();
    const existing = await prisma.notificationChannel.findUnique({ where: { id } });
    if (!existing) {
      const error = new Error('Notification channel not found');
      error.statusCode = 404;
      throw error;
    }
    const { type: _type, ...fields } = this.fields(data, existing);
    const row = await prisma.notificationChannel.update({ where: { id }, data: fields });
    this.invalidate();
    return this.sanitize(row);
  }

  async remove(id) {
    await getPrisma().notificationChannel.delete({ where: { id } });
    clearTimeout(this.bursts.get(id)?.timer);
    this.bursts.delete(id);
    clearTimeout(this.outbox.get(id)?.timer);
    this.outbox.delete(id);
    this.invalidate();
  }
}

module.exports = new NotificationChannelService();
module.exports.channelMatches = channelMatches;
module.exports.channelTakesCloudAlarm = channelTakesCloudAlarm;
module.exports.alertSnapshot = alertSnapshot;
module.exports.SECRET_MASK = SECRET_MASK;
module.exports.JOB_OPTIONS = JOB_OPTIONS;
module.exports.BURST_LIMIT = BURST_LIMIT;
module.exports.BURST_WINDOW_MS = BURST_WINDOW_MS;
module.exports.DIGEST_MAX_ALERTS = DIGEST_MAX_ALERTS;
module.exports.HOLD_MAX_MS = HOLD_MAX_MS;
module.exports.HOLD_RETRY_MS = HOLD_RETRY_MS;
