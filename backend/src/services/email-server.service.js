/**
 * The SMTP server email goes out through (Settings → Notifications → Email
 * server, admin only): notification channels, the automation Email step and
 * the card's own test all use `current()`.
 *
 * Two sources, the environment first: when SMTP_HOST is set, SMTP_* apply
 * and the card shows them read-only (existing installs and Compose files keep
 * working). Otherwise the single EmailServerConfig row, saved from the UI and
 * applied without a restart. The password is field-encrypted and returned as
 * '***'; a blank or '***' value on save keeps the stored one, for the same
 * host only (a new host needs the password typed again).
 *
 * `explainSmtpError()` turns nodemailer's errors into what to change (a 535
 * from Gmail means an app password, a TLS mismatch means the other port),
 * with the server's own words kept at the end.
 */

const { getPrisma } = require('../config/database');
const encryption = require('../utils/encryption');

const { SECURITY } = require('../constants/email-server');
const SECRET_MASK = '***';
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const MAX_ADDRESS = 320; // RFC 5321's limit; also keeps the regex's work small
const MAX_FROM = 400; // an address plus a display name
const isEmail = (value) => typeof value === 'string' && value.length <= MAX_ADDRESS && EMAIL_RE.test(value);
const HOST_RE = /^[A-Za-z0-9.-]+$|^\[?[0-9A-Fa-f:.]+\]?$/;
// nodemailer waits two minutes by default; a test click should not.
const TIMEOUTS = { connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 };

class EmailServerError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

const isGmail = (host) => /(^|\.)(gmail|googlemail)\.com$|(^|\.)google\.com$/i.test(host || '');
const isMicrosoft = (host) => /(^|\.)(office365|outlook)\.com$|(^|\.)office\.com$/i.test(host || '');

/** The From address: the configured one, else the login when it is an address. */
function fromAddress(config) {
  if (config.from) return config.from;
  if (config.username && isEmail(config.username)) return config.username;
  return 'nethelper@localhost';
}

/** SMTP_* as a config, or null when SMTP_HOST is unset. */
function fromEnv(env = process.env) {
  if (!env.SMTP_HOST) return null;
  const port = parseInt(env.SMTP_PORT, 10) || 587;
  const tls = env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : port === 465;
  return {
    source: 'environment',
    host: env.SMTP_HOST,
    port,
    security: tls ? 'tls' : 'auto',
    username: env.SMTP_USER || null,
    password: env.SMTP_PASS || null,
    from: env.SMTP_FROM || null,
  };
}

/** nodemailer transport options for a config. */
function transportOptions(config) {
  return {
    host: config.host,
    port: config.port,
    secure: config.security === 'tls',
    ...(config.security === 'starttls' && { requireTLS: true }),
    ...(config.username && { auth: { user: config.username, pass: config.password || '' } }),
    ...TIMEOUTS,
  };
}

/**
 * What went wrong, in terms of what to change. Never includes the password.
 * @param {Error} error - from nodemailer (code, responseCode, response, command)
 * @param {{ host, port, security, username, from? }} config
 */
function explainSmtpError(error, config = {}) {
  const message = String(error?.message || error || '');
  const response = String(error?.response || '').trim();
  const code = error?.code;
  const responseCode = Number(error?.responseCode) || null;
  const command = String(error?.command || '').toUpperCase();
  const where = `${config.host}:${config.port}`;
  const said = (text) => (text ? ` (the server said: ${text.slice(0, 200)})` : '');

  if (code === 'EAUTH' || responseCode === 535 || responseCode === 534) {
    let hint = ' Check the username and password.';
    if (isGmail(config.host)) {
      hint = ' Gmail takes an app password here, not your account password: turn on 2-Step Verification, then create one at myaccount.google.com/apppasswords.';
    } else if (isMicrosoft(config.host)) {
      hint = ' Microsoft 365 needs Authenticated SMTP turned on for this mailbox (admin center → the user → Mail → Manage email apps), and an app password if the account uses multi-factor sign-in.';
    }
    if (!config.username) hint = ' The server needs a login: fill in the username and password.';
    return `The mail server refused the login.${hint}${said(response || message)}`;
  }
  if (responseCode === 530 || /authentication required/i.test(response)) {
    return `The mail server needs a login before it sends mail: fill in the username and password.${said(response)}`;
  }
  if (code === 'EENVELOPE' || (responseCode >= 500 && /MAIL FROM/.test(command))) {
    return `The mail server refused the From address ${fromAddress(config)}. Many providers only send from the address you sign in with.${said(response || message)}`;
  }
  if (responseCode >= 500 && /RCPT TO/.test(command)) {
    return `The mail server refused a recipient.${said(response || message)}`;
  }
  if (code === 'EDNS' || /ENOTFOUND|EAI_AGAIN/.test(message)) {
    return `The mail server name ${config.host} could not be found. Check the host name.`;
  }
  if (/ECONNREFUSED/.test(message) || /ECONNREFUSED/.test(code || '')) {
    return `Nothing accepted the connection at ${where}. Check the host and port (587 for STARTTLS, 465 for TLS, 25 for a relay).`;
  }
  if (/wrong version number|packet length too long|ssl3_get_record|unknown protocol/i.test(message)) {
    return `TLS could not start on port ${config.port}: that port expects STARTTLS, not TLS from the first byte. Choose STARTTLS (usually port 587).`;
  }
  // Measured on Gmail: STARTTLS against 465 waits ~10 s, then "Connection closed unexpectedly".
  if (/greeting never received/i.test(message)
    || (/connection closed unexpectedly/i.test(message) && config.security !== 'tls' && Number(config.port) === 465)) {
    return `The server at ${where} never said hello. Port ${config.port} probably expects TLS from the first byte: choose TLS (usually port 465).`;
  }
  if (/STARTTLS|upgrade connection/i.test(message) && config.security === 'starttls') {
    return `The server at ${where} doesn't offer STARTTLS. Choose TLS (port 465), or "STARTTLS when offered" for a relay that has none.`;
  }
  if (/certificate|self[- ]signed|CERT_|unable to verify/i.test(message)) {
    return `The mail server's TLS certificate isn't trusted (${message.slice(0, 200)}). Check the host name matches the certificate.`;
  }
  if (code === 'ETIMEDOUT' || /timed? ?out|ETIMEDOUT/i.test(message)) {
    return `The mail server at ${where} didn't answer in time. Check the host and port, and whether a firewall blocks outgoing mail (many networks block port 25).`;
  }
  if (code === 'ESOCKET' || code === 'ECONNECTION') {
    return `The connection to ${where} failed: ${message.slice(0, 200)}`;
  }
  return `Email could not be sent: ${(response || message).slice(0, 300)}`;
}

/**
 * The connection never opened (no such name, nobody there, no network), so
 * nothing can have been sent and trying again later is safe. A server that
 * accepted the connection and then went quiet is not this.
 */
function neverConnected(error) {
  if (error?.code === 'EDNS') return true;
  if (error?.command !== 'CONN') return false;
  return /^connect E|^getaddrinfo |ENOTFOUND|EAI_AGAIN/.test(error.message || '') || /^connection timeout/i.test(error.message || '');
}

/** Wrap an SMTP failure in an Error carrying the plain-language message. */
function smtpError(error, config) {
  const wrapped = new Error(explainSmtpError(error, config));
  wrapped.code = error?.code;
  wrapped.responseCode = error?.responseCode;
  wrapped.unreachable = neverConnected(error);
  return wrapped;
}

class EmailServerService {
  constructor() {
    this.row = undefined; // undefined = not read yet; null = no row
  }

  invalidate() {
    this.row = undefined;
  }

  async getRow() {
    if (this.row === undefined) {
      this.row = await getPrisma().emailServerConfig.findFirst({ orderBy: { createdAt: 'asc' } });
    }
    return this.row;
  }

  envConfigured() {
    return Boolean(process.env.SMTP_HOST);
  }

  rowConfig(row) {
    if (!row) return null;
    return {
      source: 'settings',
      host: row.host,
      port: row.port,
      security: row.security,
      username: row.username || null,
      password: row.password ? encryption.decrypt(row.password) : null,
      from: row.fromAddress || null,
    };
  }

  /** The config email goes out through now (password in the clear), or null. */
  async current() {
    return fromEnv() || this.rowConfig(await this.getRow());
  }

  async configured() {
    return Boolean(await this.current());
  }

  /** The card: where the settings come from and the values (password masked). */
  async get() {
    const config = await this.current();
    const shown = config && {
      host: config.host,
      port: config.port,
      security: config.security,
      username: config.username,
      password: config.password ? SECRET_MASK : null,
      from: config.from,
      sendsFrom: fromAddress(config),
    };
    return { source: config?.source || null, config: shown || null };
  }

  refuseWhenEnv() {
    if (this.envConfigured()) {
      throw new EmailServerError('Email is set by the server environment (SMTP_HOST); change it there, or unset SMTP_HOST to manage it here', 409);
    }
  }

  /**
   * A config from the card's fields: validated, the password taken from
   * `stored` when left blank or masked.
   */
  fromFields(fields = {}, stored = null) {
    const host = String(fields.host || '').trim();
    if (!host) throw new EmailServerError('The mail server host is required');
    if (host.length > 253 || !HOST_RE.test(host)) throw new EmailServerError(`"${host}" is not a host name or address`);
    const port = fields.port === undefined || fields.port === null || fields.port === '' ? 587 : Number(fields.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new EmailServerError('The port must be a number from 1 to 65535');
    const security = fields.security || 'starttls';
    if (!SECURITY.includes(security)) throw new EmailServerError(`Security must be one of ${SECURITY.join(', ')}`);
    const username = String(fields.username || '').trim() || null;
    if (username && username.length > 320) throw new EmailServerError('The username is too long');
    const typed = typeof fields.password === 'string' ? fields.password : '';
    const keep = typed === '' || typed === SECRET_MASK;
    // The stored password belongs to the stored server: never send it to another host.
    if (username && keep && stored?.password && String(stored.host || '').toLowerCase() !== host.toLowerCase()) {
      throw new EmailServerError('The mail server changed, so enter its password again');
    }
    const password = username ? (keep ? stored?.password || null : typed) : null;
    if (password && password.length > 1024) throw new EmailServerError('The password is too long');
    const from = String(fields.from || '').trim() || null;
    if (from && (from.length > MAX_FROM || !isEmail(from.replace(/^[^<]*<([^<>]+)>\s*$/, '$1')))) {
      throw new EmailServerError(`"${from.slice(0, 80)}" is not an email address`);
    }
    return { source: 'settings', host, port, security, username, password, from };
  }

  async save(fields, userId) {
    this.refuseWhenEnv();
    const row = await this.getRow();
    const config = this.fromFields(fields, this.rowConfig(row));
    const data = {
      host: config.host,
      port: config.port,
      security: config.security,
      username: config.username,
      password: config.password ? encryption.encrypt(config.password) : null,
      fromAddress: config.from,
      updatedById: userId || null,
    };
    const prisma = getPrisma();
    if (row) await prisma.emailServerConfig.update({ where: { id: row.id }, data });
    else await prisma.emailServerConfig.create({ data });
    this.invalidate();
    return this.get();
  }

  async remove() {
    this.refuseWhenEnv();
    await getPrisma().emailServerConfig.deleteMany({});
    this.invalidate();
    return this.get();
  }

  /** The card's unsaved fields when given (env mode ignores them), else what applies. */
  async candidate(fields) {
    const env = fromEnv();
    if (env) return env;
    if (fields && Object.keys(fields).length) return this.fromFields(fields, this.rowConfig(await this.getRow()));
    const config = await this.current();
    if (!config) throw new EmailServerError('No mail server is set up yet');
    return config;
  }

  /** A transport for one check: built fresh, closed after. */
  transport(config) {
    const nodemailer = require('nodemailer');
    return nodemailer.createTransport(transportOptions(config));
  }

  /** Connect and log in without sending. @returns {{ ok, error? }} */
  async verify(fields) {
    const config = await this.candidate(fields);
    const transport = this.transport(config);
    try {
      await transport.verify();
      return { ok: true, sendsFrom: fromAddress(config) };
    } catch (error) {
      return { ok: false, error: explainSmtpError(error, config) };
    } finally {
      transport.close?.();
    }
  }

  /** Send one test message to `to`. @returns {{ ok, error? }} */
  async sendTest(to, fields) {
    const address = String(to || '').trim();
    if (!isEmail(address)) throw new EmailServerError('Enter the address to send the test to');
    const config = await this.candidate(fields);
    const transport = this.transport(config);
    try {
      await transport.sendMail({
        from: fromAddress(config),
        to: address,
        subject: '[Test] NetHelper email settings',
        text: [
          'This is a test from Settings → Notifications → Email server.',
          '',
          `Mail server: ${config.host}:${config.port} (${config.security === 'tls' ? 'TLS' : config.security === 'starttls' ? 'STARTTLS' : 'STARTTLS when offered'})`,
          `Sent from: ${fromAddress(config)}`,
          '',
          'Alert notifications to email channels go out the same way.',
        ].join('\n'),
      });
      return { ok: true, sendsFrom: fromAddress(config) };
    } catch (error) {
      return { ok: false, error: explainSmtpError(error, config) };
    } finally {
      transport.close?.();
    }
  }
}

module.exports = new EmailServerService();
module.exports.explainSmtpError = explainSmtpError;
module.exports.smtpError = smtpError;
module.exports.transportOptions = transportOptions;
module.exports.fromAddress = fromAddress;
module.exports.fromEnv = fromEnv;
module.exports.EmailServerError = EmailServerError;
module.exports.SECURITY = SECURITY;
module.exports.SECRET_MASK = SECRET_MASK;
