/**
 * Delivery of alert notifications: email over SMTP and webhook POSTs, plus
 * the message text both use. notification-channel.service.js decides what
 * goes where; this module only sends, and throws on failure so the Bull job
 * can retry and the channel can show why.
 *
 * Email goes through the mail server email-server.service.js says applies:
 * SMTP_* from the environment when SMTP_HOST is set, else the one saved in
 * Settings → Notifications (an unauthenticated relay needs only a host). Webhook URLs carry their secret in the path (Slack, Teams), so
 * they are never logged.
 */

const nodemailer = require('nodemailer');
const axios = require('axios');
const { ALERT_RULES } = require('../constants/alert-rules');
const logger = require('../utils/logger');
const emailServer = require('./email-server.service');
const { transportOptions, fromAddress, smtpError } = require('./email-server.service');

const WEBHOOK_TIMEOUT_MS = 5000;

/** The public address of the web UI, for links in notifications ('' when unknown). */
function appBaseUrl(env = process.env) {
  const candidates = [env.APP_BASE_URL, (env.CORS_ORIGINS || '').split(',')[0], env.FRONTEND_URL];
  const url = candidates.map((c) => (c || '').trim()).find(Boolean) || '';
  return url.replace(/\/+$/, '');
}

const ruleLabel = (rule) => ALERT_RULES[rule]?.label || rule;

/**
 * Subject, plain text and webhook payload for one alert notification.
 * @param {'opened'|'resolved'|'test'} event
 * @param {object} alert - snapshot: id, rule, severity, title, message, device {id,name}|null, port, firstSeenAt, resolvedAt, occurrences
 */
function formatAlert(event, alert, baseUrl = appBaseUrl()) {
  const url = baseUrl ? `${baseUrl}/alerts` : null;
  const severity = (alert.severity || 'info').toUpperCase();
  const subject = event === 'resolved'
    ? `[Resolved] ${alert.title}`
    : `${event === 'test' ? '[Test] ' : ''}[${severity}] ${alert.title}`;
  const lines = [
    event === 'resolved' ? `Resolved: ${alert.title}` : alert.title,
    alert.message,
    '',
    `Rule: ${ruleLabel(alert.rule)}`,
    `Severity: ${alert.severity}`,
    ...(alert.device ? [`Device: ${alert.device.name}${alert.port ? ` (port ${alert.port})` : ''}`] : []),
    `Opened: ${new Date(alert.firstSeenAt).toISOString()}`,
    ...(alert.resolvedAt ? [`Resolved: ${new Date(alert.resolvedAt).toISOString()}`] : []),
    ...(url ? ['', url] : []),
  ].filter((line) => line !== undefined && line !== null);
  const text = lines.join('\n');
  const payload = {
    event: `alert.${event}`,
    // Slack and Teams incoming webhooks show `text` as the message.
    text: `${subject}${alert.message ? `\n${alert.message}` : ''}${url ? `\n${url}` : ''}`,
    alert: {
      id: alert.id,
      rule: alert.rule,
      ruleLabel: ruleLabel(alert.rule),
      severity: alert.severity,
      title: alert.title,
      message: alert.message,
      device: alert.device || null,
      port: alert.port || null,
      occurrences: alert.occurrences ?? 1,
      firstSeenAt: alert.firstSeenAt,
      resolvedAt: alert.resolvedAt || null,
      url,
    },
    sentAt: new Date().toISOString(),
  };
  return { subject, text, payload };
}

const PROVIDER_LABELS = { aruba_central: 'Aruba Central', juniper_mist: 'Juniper Mist', cisco_meraki: 'Cisco Meraki' };

/**
 * Subject, plain text and webhook payload for a cloud alarm (CloudAlarm
 * snapshot from cloud-alarm.service alarmSnapshot()).
 * @param {'raised'|'cleared'} event
 */
function formatCloudAlarm(event, alarm, baseUrl = appBaseUrl()) {
  const cloud = alarm.integrationName || PROVIDER_LABELS[alarm.provider] || 'The cloud';
  const where = alarm.device?.name ? ` on ${alarm.device.name}` : alarm.siteName ? ` at ${alarm.siteName}` : '';
  const title = `${alarm.name}${where}`;
  const alreadyCleared = event === 'raised' && alarm.status === 'cleared';
  // Central clears some alerts on a timer: that is not the problem going away.
  const timerClear = /timer/i.test(alarm.clearedReason || '');
  const query = new URLSearchParams({ categories: 'cloud-alarm', ...(alarm.device?.id && { deviceId: alarm.device.id }) });
  const url = baseUrl ? `${baseUrl}/activity?${query}` : null;
  const subject = event === 'cleared'
    ? `[Cleared] ${cloud}: ${title}`
    : `[${(alarm.severity || 'info').toUpperCase()}] ${cloud}: ${title}`;
  const lines = [
    `${event === 'cleared' ? 'Cleared: ' : ''}${title}`,
    alarm.summary,
    '',
    `Cloud: ${cloud}`,
    `Alarm: ${alarm.name}${alarm.type && alarm.type !== alarm.name ? ` (${alarm.type})` : ''}`,
    `Severity: ${alarm.severity}`,
    ...(alarm.device?.name ? [`Device: ${alarm.device.name}`] : []),
    ...(alarm.siteName ? [`Site: ${alarm.siteName}`] : []),
    ...(alarm.count > 1 ? [`Incidents: ${alarm.count}`] : []),
    `Raised: ${new Date(alarm.raisedAt).toISOString()}`,
    ...(alarm.clearedAt && (event === 'cleared' || alreadyCleared) ? [`Cleared: ${new Date(alarm.clearedAt).toISOString()}${alarm.clearedReason ? ` (${alarm.clearedReason})` : ''}`] : []),
    ...(timerClear && (event === 'cleared' || alreadyCleared) ? ['Cleared by the cloud\'s alert timer: the problem may not be fixed.'] : []),
    '',
    `Raised by ${cloud}; acknowledge or clear it there.`,
    ...(url ? [url] : []),
  ].filter((line) => line !== undefined && line !== null);
  const payload = {
    event: `cloud-alarm.${event}`,
    text: `${subject}${alarm.summary ? `\n${alarm.summary}` : ''}${url ? `\n${url}` : ''}`,
    cloudAlarm: { ...alarm, integrationName: cloud, url },
    sentAt: new Date().toISOString(),
  };
  return { subject, text: lines.join('\n'), payload };
}

const DIGEST_TITLES = 20;
const DIGEST_STATE = { opened: 'opened', resolved: 'resolved', raised: 'raised by a cloud', cleared: 'cleared by a cloud' };

/**
 * Subject, plain text and webhook payload for a digest: what a channel
 * would have sent one by one during a burst (notification-channel.service
 * `take()`), as one message.
 * @param {{ from: string, to: string, total: number,
 *           counts: Array<{ label: string, event: string, count: number }>,
 *           alerts: Array<{ kind: 'alert'|'cloud-alarm', event: string, id, label, severity, title, device, at }>,
 *           delayed?: boolean }} digest
 *   `delayed`: held because the mail server or webhook could not be reached, so each line says when it happened.
 *   `alerts` may hold fewer entries than `total` (the first ones).
 */
function formatDigest(digest, baseUrl = appBaseUrl()) {
  const url = baseUrl ? `${baseUrl}/alerts` : null;
  const byEvent = {};
  for (const row of digest.counts) byEvent[row.event] = (byEvent[row.event] || 0) + row.count;
  const parts = Object.keys(DIGEST_STATE).filter((event) => byEvent[event]).map((event) => `${byEvent[event]} ${DIGEST_STATE[event]}`);
  const subject = `[Digest] ${digest.delayed ? 'Delayed: ' : ''}${digest.total} alert notifications: ${parts.join(', ')}`;
  const shown = digest.alerts.slice(0, DIGEST_TITLES);
  const why = digest.delayed
    ? 'held until now because the mail server or webhook could not be reached'
    : 'sent as one message because so many arrived together';
  const when = (a) => (digest.delayed && a.at ? `${new Date(a.at).toISOString()} ` : '');
  const lines = [
    `${digest.total} alert notifications between ${new Date(digest.from).toISOString()} and ${new Date(digest.to).toISOString()}, ${why}.`,
    '',
    ...digest.counts.map((row) => `${row.count} × ${row.label}: ${DIGEST_STATE[row.event] || row.event}`),
    '',
    ...shown.map((a) => `- ${when(a)}${a.event === 'resolved' || a.event === 'cleared' ? `${a.event[0].toUpperCase()}${a.event.slice(1)}: ` : ''}${a.title}`),
    ...(digest.total > shown.length ? [`…and ${digest.total - shown.length} more`] : []),
    ...(url ? ['', url] : []),
  ];
  const payload = {
    event: 'alert.digest',
    text: `${subject}\n${digest.counts.map((row) => `${row.count} × ${row.label}: ${DIGEST_STATE[row.event] || row.event}`).join('\n')}${url ? `\n${url}` : ''}`,
    total: digest.total,
    from: digest.from,
    to: digest.to,
    delayed: Boolean(digest.delayed),
    counts: digest.counts,
    alerts: digest.alerts,
    url,
    sentAt: new Date().toISOString(),
  };
  return { subject, text: lines.join('\n'), payload };
}

class NotificationService {
  constructor() {
    this.transport = null;
    this.transportKey = null;
  }

  /** Email can go out: SMTP_HOST is set, or a mail server was saved in Settings. */
  async emailConfigured() {
    return emailServer.configured();
  }

  /** A transport for the mail server that applies now, rebuilt when it changes. */
  async emailTransport() {
    const config = await emailServer.current();
    if (!config) {
      throw new Error('Email is not set up: add the mail server in Settings → Notifications → Email server');
    }
    const key = JSON.stringify(config);
    if (!this.transport || this.transportKey !== key) {
      this.transport?.close?.();
      this.transport = nodemailer.createTransport(transportOptions(config));
      this.transportKey = key;
    }
    return { transport: this.transport, config };
  }

  async sendEmail(recipients, subject, text) {
    const { transport, config } = await this.emailTransport();
    let result;
    try {
      result = await transport.sendMail({ from: fromAddress(config), to: recipients.join(', '), subject, text });
    } catch (error) {
      throw smtpError(error, config);
    }
    logger.info('Notification email sent', { recipients: recipients.length, messageId: result.messageId });
  }

  /** POST JSON; any non-2xx or network failure throws (without the URL). */
  async postWebhook(url, headers, payload) {
    try {
      await axios.post(url, payload, {
        headers: { 'Content-Type': 'application/json', ...headers },
        timeout: WEBHOOK_TIMEOUT_MS,
        maxRedirects: 0,
      });
    } catch (error) {
      const status = error.response?.status;
      const failure = new Error(status ? `The webhook answered HTTP ${status}` : `The webhook could not be reached (${error.code || error.message})`);
      // The connection never opened, so nothing arrived and it is safe to send
      // later. A timeout is not this: the message may have got there.
      failure.unreachable = !status && ['connect', 'getaddrinfo'].includes(error.syscall || error.cause?.syscall);
      throw failure;
    }
  }
}

module.exports = new NotificationService();
module.exports.formatAlert = formatAlert;
module.exports.formatCloudAlarm = formatCloudAlarm;
module.exports.formatDigest = formatDigest;
module.exports.ruleLabel = ruleLabel;
module.exports.appBaseUrl = appBaseUrl;
module.exports.WEBHOOK_TIMEOUT_MS = WEBHOOK_TIMEOUT_MS;
