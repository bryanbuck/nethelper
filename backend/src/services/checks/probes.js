/**
 * Service check probes (constants/checks.js): one function per check type,
 * Node built-ins and axios only, no credentials. Each takes
 * `{ host, port, params, timeoutMs }` and resolves to
 * `{ outcome: 'up'|'degraded'|'down', latencyMs, message, data }`; it never
 * throws. `message` is one plain line for the table ("HTTP 502",
 * "NXDOMAIN for portal.example.com from 10.0.0.53").
 *
 * Addresses on the NetHelper host itself (loopback, link-local, i.e. cloud
 * metadata, unspecified) are refused, like the HTTP Request automation step:
 * an operator picks the target and sees part of the answer. Private LAN
 * addresses are what checks are for. `allowLocal` lifts the guard (tests).
 */

const net = require('net');
const tls = require('tls');
const dgram = require('dgram');
const dns = require('dns');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const axios = require('axios');
const { isBlockedAddress } = require('../automation/http-request');

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 5;
const BANNER_MAX_CHARS = 200;
const NTP_EPOCH_OFFSET = 2208988800; // seconds from 1900-01-01 to 1970-01-01
const DAY_MS = 24 * 60 * 60 * 1000;

class ProbeError extends Error {
  constructor(message, data = {}) {
    super(message);
    this.data = data;
  }
}

const down = (message, data = {}, latencyMs = null) => ({ outcome: 'down', latencyMs, message, data });
const elapsed = (started) => Math.max(0, Math.round(Number(process.hrtime.bigint() - started) / 1e6));
const now = () => process.hrtime.bigint();
const seconds = (ms) => `${Math.round(ms / 100) / 10} s`;

/** One line, printable, bounded: device-sourced text shown in tables and alerts. */
function oneLine(text, max = BANNER_MAX_CHARS) {
  const clean = [...String(text ?? '')].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('')
    .replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function refused(host) {
  return new ProbeError(`${host} is an address on the NetHelper server itself (loopback or link-local), which a check may not use`);
}

/** Plain words for a socket error. */
function socketError(error, { host, port, timeoutMs }) {
  const where = port ? `${host}:${port}` : host;
  switch (error?.code) {
    case 'ECONNREFUSED': return `Connection refused by ${where}`;
    case 'ETIMEDOUT':
    case 'ECONNABORTED':
    case 'TIMEOUT': return `No answer from ${where} within ${seconds(timeoutMs)}`;
    case 'EHOSTUNREACH': return `${host} is unreachable from the NetHelper server`;
    case 'ENETUNREACH': return `No route from the NetHelper server to ${host}`;
    case 'ECONNRESET': return `${where} closed the connection`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN': return `The name ${host} could not be resolved`;
    case 'ADDRESS_REFUSED': return refused(host).message;
    default: return error?.message ? `${where}: ${error.message}` : `${where} failed`;
  }
}

/**
 * The address to connect to: the host itself when it is an IP, else its first
 * DNS answer. Throws a ProbeError (unresolvable name, refused address).
 */
async function resolveHost(host, { allowLocal = false } = {}) {
  const bare = String(host || '').replace(/^\[|\]$/g, '');
  if (!bare) throw new ProbeError('No address to check (the device has no IP address)');
  if (net.isIP(bare)) {
    if (!allowLocal && isBlockedAddress(bare)) throw refused(bare);
    return { address: bare, family: net.isIP(bare) };
  }
  if (!allowLocal && bare.toLowerCase() === 'localhost') throw refused(bare);
  let answers;
  try {
    answers = await dns.promises.lookup(bare, { all: true });
  } catch {
    throw new ProbeError(`The name ${bare} could not be resolved`);
  }
  if (!allowLocal && answers.some((a) => isBlockedAddress(a.address))) throw refused(bare);
  if (!answers.length) throw new ProbeError(`The name ${bare} could not be resolved`);
  return { address: answers[0].address, family: answers[0].family };
}

/** A lookup for agents (HTTP): the same guard on every answer, redirects included. */
function lookupFor(allowLocal) {
  return (hostname, options, callback) => {
    dns.lookup(hostname, options, (err, address, family) => {
      if (err) return callback(err);
      const list = Array.isArray(address) ? address.map((a) => a.address) : [address];
      if (!allowLocal && list.some(isBlockedAddress)) {
        const error = refused(hostname);
        error.code = 'ADDRESS_REFUSED';
        return callback(error);
      }
      return callback(null, address, family);
    });
  };
}

// --- TCP -----------------------------------------------------------------

function connect({ address, port, timeoutMs, onData }) {
  return new Promise((resolve, reject) => {
    const started = now();
    const socket = net.connect({ host: address, port });
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, Object.assign(new Error('timeout'), { code: 'TIMEOUT' })), timeoutMs);
    socket.once('error', (error) => finish(reject, error));
    socket.once('connect', () => {
      const connectMs = elapsed(started);
      if (!onData) return finish(resolve, { connectMs });
      let text = '';
      socket.on('data', (chunk) => {
        text += chunk.toString('utf8');
        if (text.includes('\n') || text.length >= 512) finish(resolve, { connectMs, text, firstDataMs: elapsed(started) });
      });
      socket.once('end', () => finish(resolve, { connectMs, text, firstDataMs: elapsed(started) }));
      return undefined;
    });
  });
}

async function tcp({ host, port, timeoutMs, allowLocal }) {
  const { address } = await resolveHost(host, { allowLocal });
  try {
    const { connectMs } = await connect({ address, port, timeoutMs });
    return { outcome: 'up', latencyMs: connectMs, message: `Port ${port} open (${connectMs} ms)`, data: { address } };
  } catch (error) {
    return down(socketError(error, { host, port, timeoutMs }), { address });
  }
}

// --- Service greeting ----------------------------------------------------

async function banner({ host, port, params, timeoutMs, allowLocal }) {
  const { address } = await resolveHost(host, { allowLocal });
  let result;
  try {
    result = await connect({ address, port, timeoutMs, onData: true });
  } catch (error) {
    if (error.code === 'TIMEOUT') return down(`Port ${port} sent no greeting within ${seconds(timeoutMs)}`, { address });
    return down(socketError(error, { host, port, timeoutMs }), { address });
  }
  const greeting = oneLine((result.text || '').split(/\r?\n/)[0]);
  if (!greeting) return down(`Port ${port} closed without a greeting`, { address }, result.connectMs);
  const data = { address, greeting };
  if (params.expect && !greeting.includes(params.expect)) {
    return down(`Greeting does not contain "${params.expect}": ${greeting}`, data, result.firstDataMs);
  }
  return { outcome: 'up', latencyMs: result.firstDataMs, message: greeting, data };
}

// --- TLS certificate -----------------------------------------------------

const cn = (name) => (name && (name.CN || name.O)) || null;

async function tlsCert({ host, port, params, timeoutMs, allowLocal }) {
  const { address } = await resolveHost(host, { allowLocal });
  const name = params.serverName || (net.isIP(String(host).replace(/^\[|\]$/g, '')) ? '' : String(host));
  const started = now();
  let session;
  try {
    session = await new Promise((resolve, reject) => {
      // Validation off by design (CodeQL alert #22, dismissed): this only reads the
      // peer certificate and closes without sending data, so it can report an
      // untrusted one; trust is judged below from socket.authorized.
      const socket = tls.connect({
        host: address, port, servername: name || undefined, rejectUnauthorized: false,
      });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(Object.assign(new Error('timeout'), { code: 'TIMEOUT' }));
      }, timeoutMs);
      socket.once('error', (error) => {
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      });
      socket.once('secureConnect', () => {
        clearTimeout(timer);
        const cert = socket.getPeerCertificate();
        const out = {
          cert, authorized: socket.authorized, authorizationError: socket.authorizationError || null, protocol: socket.getProtocol(),
        };
        socket.end();
        resolve(out);
      });
    });
  } catch (error) {
    return down(error.code === 'TIMEOUT' ? `No TLS handshake with ${host}:${port} within ${seconds(timeoutMs)}`
      : `TLS handshake with ${host}:${port} failed (${error.code || error.message})`, { address });
  }
  const latencyMs = elapsed(started);
  const { cert } = session;
  if (!cert || !cert.valid_to) return down(`${host}:${port} sent no certificate`, { address }, latencyMs);

  const validTo = new Date(cert.valid_to);
  const validFrom = new Date(cert.valid_from);
  const daysLeft = Math.floor((validTo.getTime() - Date.now()) / DAY_MS);
  const nameError = name ? tls.checkServerIdentity(name, cert) : undefined;
  const data = {
    address,
    subject: cn(cert.subject),
    issuer: cn(cert.issuer),
    altNames: cert.subjectaltname ? oneLine(cert.subjectaltname, 500) : null,
    validFrom: validFrom.toISOString(),
    validTo: validTo.toISOString(),
    daysLeft,
    trusted: session.authorized,
    trustError: session.authorizationError,
    nameMatches: name ? !nameError : null,
    protocol: session.protocol,
  };
  if (validTo.getTime() < Date.now()) return down(`Certificate expired on ${validTo.toISOString().slice(0, 10)}`, data, latencyMs);
  if (validFrom.getTime() > Date.now()) return down(`Certificate not valid until ${validFrom.toISOString().slice(0, 10)}`, data, latencyMs);
  if (params.requireTrusted && !session.authorized) {
    return down(`Certificate not trusted (${session.authorizationError || 'unknown issuer'})`, data, latencyMs);
  }
  const warnDays = Number.isFinite(params.warnDays) ? params.warnDays : 21;
  if (daysLeft < warnDays) {
    return { outcome: 'degraded', latencyMs, message: `Certificate expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`, data: { ...data, expiring: true } };
  }
  if (nameError) return { outcome: 'degraded', latencyMs, message: `Certificate is not for ${name} (${data.subject || 'no name'})`, data };
  return { outcome: 'up', latencyMs, message: `Certificate valid for ${daysLeft} days (${data.issuer || 'unknown issuer'})`, data };
}

// --- Web page ------------------------------------------------------------

/** "200-399,401" -> (status) => boolean. Throws on a malformed spec. */
function statusMatcher(spec) {
  const parts = String(spec || '200-399').split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) throw new Error('expected status is empty');
  const ranges = parts.map((part) => {
    const m = /^(\d{3})(?:\s*-\s*(\d{3}))?$/.exec(part);
    if (!m) throw new Error(`"${part}" is not a status code or range`);
    const lo = Number(m[1]);
    const hi = Number(m[2] || m[1]);
    if (lo < 100 || hi > 599 || lo > hi) throw new Error(`"${part}" is not a status code or range`);
    return [lo, hi];
  });
  return (status) => ranges.some(([lo, hi]) => status >= lo && status <= hi);
}

const portOf = (protocol, port) => String(port || (protocol === 'http:' ? 80 : 443));

/**
 * follow-redirects hook: a redirect to an address literal skips the agents'
 * lookup, so check it here. A redirect to another host, port or scheme drops
 * the sign-in headers (`strip`), so a check's password or token never goes
 * anywhere but where it was set for.
 */
function redirectGuard(allowLocal, { origin = null, strip = [] } = {}) {
  return (options) => {
    const target = String(options.hostname || '').replace(/^\[|\]$/g, '');
    if (!allowLocal && (target.toLowerCase() === 'localhost' || (net.isIP(target) && isBlockedAddress(target)))) {
      throw Object.assign(refused(target), { code: 'ADDRESS_REFUSED' });
    }
    if (!strip.length || !origin) return;
    const same = target.toLowerCase() === origin.hostname.replace(/^\[|\]$/g, '').toLowerCase()
      && options.protocol === origin.protocol
      && portOf(options.protocol, options.port) === portOf(origin.protocol, origin.port);
    if (same || !options.headers) return;
    const names = strip.map((n) => n.toLowerCase());
    for (const key of Object.keys(options.headers)) if (names.includes(key.toLowerCase())) delete options.headers[key];
  };
}

/** The headers a web page check signs in with (params as revealed, secret in plain). */
function authHeaders(params) {
  const secret = params.authSecret || '';
  switch (params.authType) {
    case 'basic': return { Authorization: `Basic ${Buffer.from(`${params.authUser || ''}:${secret}`, 'utf8').toString('base64')}` };
    case 'bearer': return { Authorization: `Bearer ${secret}` };
    case 'header': return params.authHeader ? { [params.authHeader]: secret } : {};
    default: return {};
  }
}

function urlFor({ host, port, params }) {
  const scheme = params.scheme === 'http' ? 'http' : 'https';
  const bare = String(host).replace(/^\[|\]$/g, '');
  const hostPart = net.isIP(bare) === 6 ? `[${bare}]` : bare;
  const defaultPort = scheme === 'https' ? 443 : 80;
  const path = String(params.path || '/').startsWith('/') ? String(params.path || '/') : `/${params.path}`;
  return `${scheme}://${hostPart}${port && port !== defaultPort ? `:${port}` : ''}${path}`;
}

async function web({ host, port, params, timeoutMs, allowLocal }) {
  const bare = String(host || '').replace(/^\[|\]$/g, '');
  if (!bare) throw new ProbeError('No address to check (the device has no IP address)');
  if (!allowLocal && (bare.toLowerCase() === 'localhost' || (net.isIP(bare) && isBlockedAddress(bare)))) throw refused(bare);
  const url = urlFor({ host, port, params });
  const matches = statusMatcher(params.expectStatus);
  const auth = authHeaders(params);
  const lookup = lookupFor(allowLocal);
  const started = now();
  let response;
  try {
    response = await axios.request({
      method: 'GET',
      url,
      timeout: timeoutMs,
      maxRedirects: params.followRedirects ? MAX_REDIRECTS : 0,
      beforeRedirect: redirectGuard(allowLocal, { origin: new URL(url), strip: Object.keys(auth) }),
      maxContentLength: MAX_BODY_BYTES,
      responseType: 'text',
      transformResponse: (d) => d,
      validateStatus: () => true,
      proxy: false,
      headers: { 'User-Agent': 'NetHelper-check', Accept: '*/*', ...auth },
      httpAgent: new http.Agent({ lookup }),
      httpsAgent: new https.Agent({ lookup, rejectUnauthorized: !params.ignoreTlsErrors }),
    });
  } catch (error) {
    const code = error.code || error.cause?.code;
    if (code === 'ADDRESS_REFUSED') return down(refused(bare).message, { url });
    if (code && /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(code)) {
      return down(`Certificate not accepted (${code}); turn on "Ignore certificate errors" for a self-signed page`, { url });
    }
    if (code === 'ERR_FR_TOO_MANY_REDIRECTS') return down(`More than ${MAX_REDIRECTS} redirects`, { url });
    if (code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message)) return down('Page larger than 1 MB', { url });
    return down(socketError({ code: code === 'ECONNABORTED' ? 'TIMEOUT' : code, message: error.message }, { host: bare, port, timeoutMs }), { url });
  }
  const latencyMs = elapsed(started);
  const { status } = response;
  const body = typeof response.data === 'string' ? response.data : '';
  const finalUrl = response.request?.res?.responseUrl || url;
  const data = { url, finalUrl: finalUrl !== url ? finalUrl : null, status, bytes: Buffer.byteLength(body) };
  if (!matches(status)) {
    const location = status >= 300 && status < 400 && response.headers?.location ? ` to ${oneLine(response.headers.location, 120)}` : '';
    const refusedSignIn = (status === 401 || status === 403) && Object.keys(auth).length ? ': the sign-in was refused' : '';
    return down(`HTTP ${status}${location} (expected ${params.expectStatus || '200-399'})${refusedSignIn}`, data, latencyMs);
  }
  if (params.keyword && !body.includes(params.keyword)) {
    return down(`HTTP ${status}, but the page does not contain "${params.keyword}"`, data, latencyMs);
  }
  if (Number.isFinite(params.maxResponseMs) && params.maxResponseMs > 0 && latencyMs > params.maxResponseMs) {
    return { outcome: 'degraded', latencyMs, message: `HTTP ${status} in ${latencyMs} ms (slower than ${params.maxResponseMs} ms)`, data };
  }
  return { outcome: 'up', latencyMs, message: `HTTP ${status} in ${latencyMs} ms`, data };
}

// --- DNS -----------------------------------------------------------------

const DNS_ERRORS = {
  ENOTFOUND: 'NXDOMAIN',
  ENODATA: 'no record of that type',
  ESERVFAIL: 'SERVFAIL',
  EREFUSED: 'REFUSED',
  ECONNREFUSED: 'connection refused',
  ETIMEOUT: 'no answer',
  EFORMERR: 'FORMERR',
  EBADRESP: 'a malformed answer',
};

function formatAnswer(type, answer) {
  if (type === 'MX') return `${answer.priority} ${answer.exchange}`;
  if (type === 'TXT') return Array.isArray(answer) ? answer.join('') : String(answer);
  if (type === 'SOA') return `${answer.nsname} ${answer.hostmaster} ${answer.serial}`;
  return String(answer);
}

/** The name a PTR record is looked up under: 10.1.2.3 -> 3.2.1.10.in-addr.arpa. A name stays as it is. */
function ptrName(name) {
  const ip = name.replace(/%.*$/, '');
  const family = net.isIP(ip);
  if (family === 4) return `${ip.split('.').reverse().join('.')}.in-addr.arpa`;
  if (family !== 6) return name;
  // The URL parser writes any IPv6 form as compressed hex groups.
  const [head, tail] = new URL(`http://[${ip}]/`).hostname.slice(1, -1).split('::');
  const groups = (part) => (part ? part.split(':') : []);
  const missing = 8 - groups(head).length - groups(tail).length;
  const all = [...groups(head), ...Array(tail === undefined ? 0 : missing).fill('0'), ...groups(tail)];
  return `${all.map((g) => g.padStart(4, '0')).join('').split('').reverse().join('.')}.ip6.arpa`;
}

async function dnsQuery({ host, port, params, timeoutMs, allowLocal }) {
  const { address, family } = await resolveHost(host, { allowLocal });
  const name = String(params.name || '').trim();
  if (!name) throw new ProbeError('No name to look up');
  const type = params.recordType || 'A';
  const resolver = new dns.promises.Resolver({ timeout: timeoutMs, tries: 1 });
  resolver.setServers([family === 6 ? `[${address}]:${port || 53}` : `${address}:${port || 53}`]);
  const started = now();
  let answers;
  try {
    answers = await resolver.resolve(type === 'PTR' ? ptrName(name) : name, type);
  } catch (error) {
    const latencyMs = elapsed(started);
    const what = DNS_ERRORS[error.code] || error.code || error.message;
    const answered = !['ETIMEOUT', 'ECONNREFUSED'].includes(error.code);
    return down(`${what} for ${name} ${type} from ${host}${error.code === 'ETIMEOUT' ? ` within ${seconds(timeoutMs)}` : ''}`,
      { address, rcode: error.code || null }, answered ? latencyMs : null);
  }
  const latencyMs = elapsed(started);
  const list = (Array.isArray(answers) ? answers : [answers]).map((a) => oneLine(formatAnswer(type, a), 255)).slice(0, 20);
  const data = { address, answers: list };
  if (params.expect && !list.some((a) => a.includes(params.expect))) {
    return down(`${name} ${type} answered ${list.join(', ') || 'nothing'}, not "${params.expect}"`, data, latencyMs);
  }
  const shown = list.slice(0, 3).join(', ') + (list.length > 3 ? ` (+${list.length - 3})` : '');
  return { outcome: 'up', latencyMs, message: `${name} ${type} → ${shown} (${latencyMs} ms)`, data };
}

// --- NTP -----------------------------------------------------------------

const ntpSeconds = (buffer, offset) => buffer.readUInt32BE(offset) - NTP_EPOCH_OFFSET + buffer.readUInt32BE(offset + 4) / 2 ** 32;

/** Pure: offset/stratum/leap from an SNTP reply (RFC 4330), t1/t4 in ms since 1970. */
function parseNtpReply(reply, t1, t4) {
  if (!reply || reply.length < 48) throw new ProbeError('Not an NTP reply (too short)');
  const leap = reply[0] >> 6;
  const mode = reply[0] & 0x07;
  const stratum = reply[1];
  if (mode !== 4 && mode !== 5) throw new ProbeError(`Not an NTP server reply (mode ${mode})`);
  const refId = stratum <= 1 ? reply.subarray(12, 16).toString('ascii').replace(/\0+$/, '') : [...reply.subarray(12, 16)].join('.');
  const t2 = ntpSeconds(reply, 32) * 1000;
  const t3 = ntpSeconds(reply, 40) * 1000;
  const offsetMs = Math.round(((t2 - t1) + (t3 - t4)) / 2);
  const delayMs = Math.max(0, Math.round((t4 - t1) - (t3 - t2)));
  return {
    leap, stratum, refId, offsetMs, delayMs,
  };
}

async function ntp({ host, port, params, timeoutMs, allowLocal }) {
  const { address, family } = await resolveHost(host, { allowLocal });
  const request = Buffer.alloc(48);
  request[0] = 0x23; // LI 0, version 4, mode 3 (client)
  let reply;
  let t1;
  let t4;
  const started = now();
  try {
    reply = await new Promise((resolve, reject) => {
      const socket = dgram.createSocket(family === 6 ? 'udp6' : 'udp4');
      const timer = setTimeout(() => {
        socket.close();
        reject(Object.assign(new Error('timeout'), { code: 'TIMEOUT' }));
      }, timeoutMs);
      socket.once('error', (error) => {
        clearTimeout(timer);
        socket.close();
        reject(error);
      });
      socket.once('message', (msg) => {
        t4 = Date.now();
        clearTimeout(timer);
        socket.close();
        resolve(msg);
      });
      t1 = Date.now();
      socket.send(request, port || 123, address);
    });
  } catch (error) {
    return down(error.code === 'TIMEOUT' ? `No NTP answer from ${host} within ${seconds(timeoutMs)}`
      : socketError(error, { host, port, timeoutMs }), { address });
  }
  const latencyMs = elapsed(started);
  let parsed;
  try {
    parsed = parseNtpReply(reply, t1, t4);
  } catch (error) {
    return down(error.message, { address }, latencyMs);
  }
  const data = { address, ...parsed };
  if (parsed.stratum === 0) return down(`${host} refused the query (Kiss-o'-Death ${parsed.refId || ''})`.trim(), data, latencyMs);
  if (parsed.leap === 3 || parsed.stratum >= 16) {
    return { outcome: 'degraded', latencyMs, message: `${host} answers, but its clock is not synchronized`, data };
  }
  const limit = Number.isFinite(params.maxOffsetMs) ? params.maxOffsetMs : 1000;
  const sign = parsed.offsetMs > 0 ? '+' : '';
  if (Math.abs(parsed.offsetMs) > limit) {
    return { outcome: 'degraded', latencyMs, message: `Clock differs from the NetHelper server by ${sign}${parsed.offsetMs} ms (limit ${limit} ms)`, data };
  }
  return { outcome: 'up', latencyMs, message: `Stratum ${parsed.stratum}, offset ${sign}${parsed.offsetMs} ms`, data };
}

// --- RADIUS (RFC 5997 Status-Server) ------------------------------------

const RADIUS = {
  ACCESS_ACCEPT: 2, ACCESS_REJECT: 3, ACCOUNTING_RESPONSE: 5, STATUS_SERVER: 12, NAS_IDENTIFIER: 32, MESSAGE_AUTHENTICATOR: 80,
};
const RADIUS_CODES = { 2: 'Access-Accept', 3: 'Access-Reject', 5: 'Accounting-Response', 11: 'Access-Challenge' };

const hmacMd5 = (secret, data) => crypto.createHmac('md5', secret).update(data).digest();
const md5 = (...parts) => crypto.createHash('md5').update(Buffer.concat(parts)).digest();

/**
 * A Status-Server request: NAS-Identifier "NetHelper" and a
 * Message-Authenticator (HMAC-MD5 over the packet with that attribute zeroed,
 * keyed by the shared secret), which RFC 5997 requires. Pure but for the
 * random id and authenticator, which tests may pass in.
 */
function statusServerPacket(secret, { id = crypto.randomInt(256), authenticator = crypto.randomBytes(16) } = {}) {
  const nas = Buffer.from('NetHelper', 'utf8');
  const attrs = Buffer.concat([
    Buffer.from([RADIUS.NAS_IDENTIFIER, 2 + nas.length]), nas,
    Buffer.from([RADIUS.MESSAGE_AUTHENTICATOR, 18]), Buffer.alloc(16),
  ]);
  const packet = Buffer.concat([Buffer.from([RADIUS.STATUS_SERVER, id, 0, 0]), authenticator, attrs]);
  packet.writeUInt16BE(packet.length, 2);
  hmacMd5(secret, packet).copy(packet, packet.length - 16);
  return { packet, id, authenticator };
}

/** The attributes of a RADIUS packet: [{ type, offset, length }]. */
function radiusAttributes(packet, length) {
  const out = [];
  for (let at = 20; at + 2 <= length;) {
    const attrLength = packet[at + 1];
    if (attrLength < 2 || at + attrLength > length) throw new Error('malformed attribute');
    out.push({ type: packet[at], offset: at, length: attrLength });
    at += attrLength;
  }
  return out;
}

/**
 * Check a reply against the request: same id, Response Authenticator =
 * MD5(code+id+length+request authenticator+attributes+secret), and its
 * Message-Authenticator when it has one. Returns { code } or throws.
 */
function verifyRadiusReply(reply, { id, authenticator, secret }) {
  if (reply.length < 20) throw new Error('The answer is too short to be RADIUS');
  const length = reply.readUInt16BE(2);
  if (length < 20 || length > reply.length) throw new Error('The answer has a bad length');
  if (reply[1] !== id) throw new Error('The answer is for another request');
  const secretBuf = Buffer.from(secret, 'utf8');
  const expected = md5(reply.subarray(0, 4), authenticator, reply.subarray(20, length), secretBuf);
  if (!crypto.timingSafeEqual(expected, reply.subarray(4, 20))) throw Object.assign(new Error('unsigned'), { code: 'BAD_SIGNATURE' });
  const ma = radiusAttributes(reply, length).find((a) => a.type === RADIUS.MESSAGE_AUTHENTICATOR && a.length === 18);
  if (ma) {
    const copy = Buffer.from(reply.subarray(0, length));
    authenticator.copy(copy, 4);
    copy.fill(0, ma.offset + 2, ma.offset + 18);
    if (!crypto.timingSafeEqual(hmacMd5(secretBuf, copy), reply.subarray(ma.offset + 2, ma.offset + 18))) {
      throw Object.assign(new Error('unsigned'), { code: 'BAD_SIGNATURE' });
    }
  }
  return { code: reply[0] };
}

async function radius({ host, port, params, timeoutMs, allowLocal }) {
  const secret = params.secret || '';
  if (!secret) throw new ProbeError('No shared secret set');
  const { address, family } = await resolveHost(host, { allowLocal });
  const request = statusServerPacket(secret);
  const started = now();
  let reply;
  try {
    reply = await new Promise((resolve, reject) => {
      const socket = dgram.createSocket(family === 6 ? 'udp6' : 'udp4');
      const finish = (fn, value) => {
        clearTimeout(timer); // eslint-disable-line no-use-before-define
        socket.close();
        fn(value);
      };
      const timer = setTimeout(() => finish(reject, Object.assign(new Error('timeout'), { code: 'TIMEOUT' })), timeoutMs);
      socket.once('error', (error) => finish(reject, error));
      // Answers to another id (a late reply) are ignored, not taken.
      socket.on('message', (msg) => {
        if (msg.length >= 2 && msg[1] === request.id) finish(resolve, msg);
      });
      socket.send(request.packet, port || 1812, address);
    });
  } catch (error) {
    return down(error.code === 'TIMEOUT'
      ? `No RADIUS answer from ${host} within ${seconds(timeoutMs)}: check the shared secret, that this server is a RADIUS client there, and that it answers Status-Server (FreeRADIUS: status_server = yes)`
      : socketError(error, { host, port, timeoutMs }), { address });
  }
  const latencyMs = elapsed(started);
  let code;
  try {
    ({ code } = verifyRadiusReply(reply, { id: request.id, authenticator: request.authenticator, secret }));
  } catch (error) {
    if (error.code === 'BAD_SIGNATURE') return down(`${host} answered, but not signed with this shared secret`, { address }, latencyMs);
    return down(error.message, { address }, latencyMs);
  }
  const name = RADIUS_CODES[code] || `code ${code}`;
  const data = { address, reply: name };
  if (code === RADIUS.ACCESS_ACCEPT || code === RADIUS.ACCOUNTING_RESPONSE) return { outcome: 'up', latencyMs, message: `${name} in ${latencyMs} ms`, data };
  if (code === RADIUS.ACCESS_REJECT) {
    return {
      outcome: 'degraded', latencyMs, message: `${host} answers, but rejected Status-Server (${name}); it may not have Status-Server turned on`, data,
    };
  }
  return down(`Unexpected RADIUS answer: ${name}`, data, latencyMs);
}

// --- entry ---------------------------------------------------------------

const PROBES = {
  tcp, http: web, tls: tlsCert, dns: dnsQuery, banner, ntp, radius,
};

/**
 * Run one probe. `target` = { type, host, port, params, timeoutMs }.
 * Never throws: a failure is a `down` result.
 */
async function runProbe(target, { allowLocal = false } = {}) {
  const probe = PROBES[target.type];
  if (!probe) return down(`Unknown check type ${target.type}`);
  try {
    return await probe({ ...target, params: target.params || {}, allowLocal });
  } catch (error) {
    if (error instanceof ProbeError) return down(error.message, error.data);
    return down(`Check failed: ${error.message}`);
  }
}

module.exports = {
  runProbe, statusMatcher, parseNtpReply, urlFor, resolveHost, oneLine, redirectGuard, authHeaders, statusServerPacket, verifyRadiusReply, ProbeError,
};
