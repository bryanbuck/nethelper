/**
 * services/checks/probes.js against stand-in servers on 127.0.0.1 (the
 * loopback guard is lifted with allowLocal, and checked on its own).
 */
const net = require('net');
const http = require('http');
const https = require('https');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  runProbe, statusMatcher, parseNtpReply, urlFor, redirectGuard,
} = require('../../src/services/checks/probes');

const local = { allowLocal: true };
const closers = [];
afterAll(async () => {
  for (const close of closers) await close();
});

function listen(server, type = 'tcp') {
  return new Promise((resolve) => {
    if (type === 'udp') {
      server.bind(0, '127.0.0.1', () => {
        closers.push(() => new Promise((r) => server.close(r)));
        resolve(server.address().port);
      });
      return;
    }
    server.listen(0, '127.0.0.1', () => {
      closers.push(() => new Promise((r) => server.close(() => r())));
      resolve(server.address().port);
    });
  });
}

/** A closed port: listen, note the port, close. */
async function closedPort() {
  const server = net.createServer();
  const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
  await new Promise((r) => server.close(r));
  return port;
}

describe('guard', () => {
  test.each(['127.0.0.1', 'localhost', '169.254.169.254', '::1', '0.0.0.0'])('%s is refused without allowLocal', async (host) => {
    const result = await runProbe({ type: 'tcp', host, port: 80, timeoutMs: 1000 });
    expect(result.outcome).toBe('down');
    expect(result.message).toMatch(/NetHelper server itself/);
  });

  test('a web check to the metadata address is refused before connecting', async () => {
    const result = await runProbe({ type: 'http', host: '169.254.169.254', port: 80, params: { scheme: 'http' }, timeoutMs: 1000 });
    expect(result.message).toMatch(/NetHelper server itself/);
  });

  test('no host says so', async () => {
    const result = await runProbe({ type: 'tcp', host: '', port: 80, timeoutMs: 1000 });
    expect(result).toMatchObject({ outcome: 'down', message: expect.stringMatching(/no IP address/) });
  });
});

describe('tcp', () => {
  test('an open port is up with its connect time', async () => {
    const port = await listen(net.createServer((s) => s.end()));
    const result = await runProbe({ type: 'tcp', host: '127.0.0.1', port, timeoutMs: 2000 }, local);
    expect(result.outcome).toBe('up');
    expect(result.message).toMatch(new RegExp(`Port ${port} open`));
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  test('a closed port is down, refused', async () => {
    const port = await closedPort();
    const result = await runProbe({ type: 'tcp', host: '127.0.0.1', port, timeoutMs: 2000 }, local);
    expect(result).toMatchObject({ outcome: 'down', message: expect.stringMatching(/refused/) });
  });
});

describe('banner', () => {
  test('the first line is the result; expect matches', async () => {
    const port = await listen(net.createServer((s) => s.end('220 mail.example.test ESMTP ready\r\nmore\r\n')));
    const up = await runProbe({ type: 'banner', host: '127.0.0.1', port, params: { expect: 'ESMTP' }, timeoutMs: 2000 }, local);
    expect(up).toMatchObject({ outcome: 'up', message: '220 mail.example.test ESMTP ready' });
    const miss = await runProbe({ type: 'banner', host: '127.0.0.1', port, params: { expect: 'SSH-2.0' }, timeoutMs: 2000 }, local);
    expect(miss).toMatchObject({ outcome: 'down', message: expect.stringMatching(/does not contain "SSH-2.0"/) });
  });

  test('a silent service is down after the timeout', async () => {
    const port = await listen(net.createServer(() => {}));
    const result = await runProbe({ type: 'banner', host: '127.0.0.1', port, params: {}, timeoutMs: 300 }, local);
    expect(result).toMatchObject({ outcome: 'down', message: expect.stringMatching(/no greeting/) });
  });

  test('control characters never reach the result', async () => {
    const port = await listen(net.createServer((s) => s.end('SSH-2.0-x\u001b[31m\u0007\n')));
    const result = await runProbe({ type: 'banner', host: '127.0.0.1', port, params: {}, timeoutMs: 2000 }, local);
    expect(result.message).toBe('SSH-2.0-x [31m');
  });
});

describe('http', () => {
  let port;
  beforeAll(async () => {
    port = await listen(http.createServer((req, res) => {
      if (req.url === '/ok') return res.end('<h1>Welcome to the portal</h1>');
      if (req.url === '/move') {
        res.writeHead(302, { Location: '/ok' });
        return res.end();
      }
      if (req.url === '/slow') return setTimeout(() => res.end('late'), 150);
      res.writeHead(502);
      return res.end('bad gateway');
    }));
  });
  const web = (params, timeoutMs = 2000, opts = local) => runProbe({
    type: 'http', host: '127.0.0.1', port, params: { scheme: 'http', expectStatus: '200-399', ...params }, timeoutMs,
  }, opts);

  test('a page that loads is up; its keyword is checked', async () => {
    expect(await web({ path: '/ok', keyword: 'Welcome' })).toMatchObject({ outcome: 'up', message: expect.stringMatching(/^HTTP 200 in/) });
    expect(await web({ path: '/ok', keyword: 'Sign in' })).toMatchObject({ outcome: 'down', message: expect.stringMatching(/does not contain "Sign in"/) });
  });

  test('an unexpected status is down and says what was expected', async () => {
    expect(await web({ path: '/broken' })).toMatchObject({ outcome: 'down', message: 'HTTP 502 (expected 200-399)' });
    expect(await web({ path: '/broken', expectStatus: '500-599' })).toMatchObject({ outcome: 'up' });
  });

  test('redirects are not followed unless asked; a redirect names its target', async () => {
    expect(await web({ path: '/move', expectStatus: '200' })).toMatchObject({ outcome: 'down', message: 'HTTP 302 to /ok (expected 200)' });
    const followed = await web({ path: '/move', expectStatus: '200', followRedirects: true });
    expect(followed).toMatchObject({ outcome: 'up' });
    expect(followed.data.finalUrl).toMatch(/\/ok$/);
  });

  test('a redirect to a refused address literal is refused', () => {
    expect(() => redirectGuard(false)({ hostname: '169.254.169.254' })).toThrow(/NetHelper server itself/);
    expect(() => redirectGuard(false)({ hostname: '[::1]' })).toThrow(/NetHelper server itself/);
    expect(() => redirectGuard(false)({ hostname: '10.1.2.3' })).not.toThrow();
    expect(() => redirectGuard(true)({ hostname: '127.0.0.1' })).not.toThrow();
  });

  test('slower than the limit is degraded', async () => {
    expect(await web({ path: '/slow', maxResponseMs: 50 })).toMatchObject({ outcome: 'degraded', message: expect.stringMatching(/slower than 50 ms/) });
  });

  test('a timeout says how long it waited', async () => {
    expect(await web({ path: '/slow' }, 50)).toMatchObject({ outcome: 'down', message: expect.stringMatching(/within 0.1 s|within 0 s/) });
  });

  test('urlFor leaves out the scheme default port and brackets IPv6', () => {
    expect(urlFor({ host: 'portal.example.test', port: 443, params: { scheme: 'https', path: '/login' } })).toBe('https://portal.example.test/login');
    expect(urlFor({ host: 'fd00::5', port: 8080, params: { scheme: 'http', path: 'x' } })).toBe('http://[fd00::5]:8080/x');
  });
});

describe('statusMatcher', () => {
  test('codes, ranges and lists', () => {
    const m = statusMatcher('200-299, 401');
    expect([200, 299, 401].every(m)).toBe(true);
    expect([300, 400, 500].some(m)).toBe(false);
  });
  test.each(['2xx', '600', '300-200'])('"%s" is refused', (spec) => {
    expect(() => statusMatcher(spec)).toThrow();
  });
  test('blank is the default range', () => {
    expect(statusMatcher('')(200)).toBe(true);
    expect(statusMatcher('')(404)).toBe(false);
  });
});

// A self-signed certificate made with openssl for the TLS tests (skipped without it).
let cert = null;
try {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nh-check-'));
  const key = path.join(dir, 'key.pem');
  const crt = path.join(dir, 'crt.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '10',
    '-subj', '/CN=portal.example.test', '-addext', 'subjectAltName=DNS:portal.example.test'], { stdio: 'ignore' });
  cert = { key: fs.readFileSync(key), cert: fs.readFileSync(crt) };
  fs.rmSync(dir, { recursive: true, force: true });
} catch {
  cert = null;
}
const withCert = cert ? describe : describe.skip;

withCert('tls and https', () => {
  let port;
  beforeAll(async () => {
    port = await listen(https.createServer(cert, (req, res) => res.end('secure hello')));
  });

  test('a certificate inside the warning window is degraded and marked expiring', async () => {
    const result = await runProbe({
      type: 'tls', host: '127.0.0.1', port, params: { serverName: 'portal.example.test', warnDays: 21 }, timeoutMs: 3000,
    }, local);
    expect(result.outcome).toBe('degraded');
    expect(result.message).toMatch(/expires in (9|10) days/);
    expect(result.data).toMatchObject({
      subject: 'portal.example.test', expiring: true, trusted: false, nameMatches: true,
    });
  });

  test('outside the window it is up; a required trusted chain makes it down', async () => {
    const base = { type: 'tls', host: '127.0.0.1', port, timeoutMs: 3000 };
    expect(await runProbe({ ...base, params: { serverName: 'portal.example.test', warnDays: 5 } }, local)).toMatchObject({ outcome: 'up' });
    expect(await runProbe({ ...base, params: { warnDays: 5, requireTrusted: true } }, local))
      .toMatchObject({ outcome: 'down', message: expect.stringMatching(/not trusted/) });
  });

  test('a name the certificate is not for is degraded', async () => {
    const result = await runProbe({
      type: 'tls', host: '127.0.0.1', port, params: { serverName: 'other.example.test', warnDays: 5 }, timeoutMs: 3000,
    }, local);
    expect(result).toMatchObject({ outcome: 'degraded', message: expect.stringMatching(/not for other.example.test/) });
  });

  test('a self-signed page fails the web check unless certificate errors are ignored', async () => {
    const base = { type: 'http', host: '127.0.0.1', port, timeoutMs: 3000 };
    expect(await runProbe({ ...base, params: { scheme: 'https', path: '/' } }, local))
      .toMatchObject({ outcome: 'down', message: expect.stringMatching(/Certificate not accepted/) });
    expect(await runProbe({ ...base, params: { scheme: 'https', path: '/', ignoreTlsErrors: true, keyword: 'secure' } }, local))
      .toMatchObject({ outcome: 'up' });
  });
});

describe('dns', () => {
  // A tiny responder: A queries for ok.example.test answer 192.0.2.10; anything else is NXDOMAIN.
  let port;
  let mute = false;
  const asked = [];
  beforeAll(async () => {
    const server = dgram.createSocket('udp4');
    server.on('message', (msg, rinfo) => {
      if (mute) return;
      let i = 12;
      const labels = [];
      while (msg[i] !== 0) {
        labels.push(msg.subarray(i + 1, i + 1 + msg[i]).toString());
        i += msg[i] + 1;
      }
      const question = msg.subarray(12, i + 5);
      const qtype = msg.readUInt16BE(i + 1);
      asked.push(labels.join('.'));
      const found = labels.join('.') === 'ok.example.test' && qtype === 1;
      const header = Buffer.alloc(12);
      msg.copy(header, 0, 0, 2);
      header.writeUInt16BE(found ? 0x8180 : 0x8183, 2);
      header.writeUInt16BE(1, 4);
      header.writeUInt16BE(found ? 1 : 0, 6);
      const answer = found ? Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 10]) : Buffer.alloc(0);
      server.send(Buffer.concat([header, question, answer]), rinfo.port, rinfo.address);
    });
    port = await listen(server, 'udp');
  });
  const query = (params, timeoutMs = 2000) => runProbe({
    type: 'dns', host: '127.0.0.1', port, params: { recordType: 'A', ...params }, timeoutMs,
  }, local);

  test('an answer is up and listed; expect matches', async () => {
    const result = await query({ name: 'ok.example.test', expect: '192.0.2.10' });
    expect(result.outcome).toBe('up');
    expect(result.message).toMatch(/ok.example.test A → 192.0.2.10/);
    expect(result.data.answers).toEqual(['192.0.2.10']);
    expect(await query({ name: 'ok.example.test', expect: '192.0.2.99' })).toMatchObject({ outcome: 'down', message: expect.stringMatching(/not "192.0.2.99"/) });
  });

  test.each([
    ['10.1.2.3', '3.2.1.10.in-addr.arpa'],
    ['2001:db8::1', `1.${'0.'.repeat(23)}8.b.d.0.1.0.0.2.ip6.arpa`],
    ['2001:0db8:0:0:0:0:0:1', `1.${'0.'.repeat(23)}8.b.d.0.1.0.0.2.ip6.arpa`],
    ['3.2.1.10.in-addr.arpa', '3.2.1.10.in-addr.arpa'],
  ])('a PTR check on %s asks for its reverse name', async (name, reverse) => {
    asked.length = 0;
    const result = await query({ name, recordType: 'PTR' });
    expect(asked[0]).toBe(reverse);
    expect(result.message).toContain(`${name} PTR`);
  });

  test('NXDOMAIN is down and named', async () => {
    expect(await query({ name: 'missing.example.test' })).toMatchObject({ outcome: 'down', message: expect.stringMatching(/^NXDOMAIN for missing.example.test A/) });
  });

  test('a server that does not answer is down after the timeout', async () => {
    mute = true;
    try {
      expect(await query({ name: 'ok.example.test' }, 300)).toMatchObject({ outcome: 'down', message: expect.stringMatching(/^no answer/), latencyMs: null });
    } finally {
      mute = false;
    }
  });
});

describe('ntp', () => {
  const NTP_OFFSET = 2208988800;
  const writeTime = (buf, at, ms) => {
    const secs = Math.floor(ms / 1000);
    buf.writeUInt32BE(secs + NTP_OFFSET, at);
    buf.writeUInt32BE(Math.floor(((ms % 1000) / 1000) * 2 ** 32), at + 4);
  };
  function reply({ stratum = 2, skewMs = 0, leap = 0 } = {}) {
    const buf = Buffer.alloc(48);
    buf[0] = (leap << 6) | (4 << 3) | 4;
    buf[1] = stratum;
    buf.set([192, 0, 2, 1], 12);
    const t = Date.now() + skewMs;
    writeTime(buf, 32, t);
    writeTime(buf, 40, t);
    return buf;
  }

  test('parseNtpReply computes the offset', () => {
    const t1 = Date.now();
    const parsed = parseNtpReply(reply({ skewMs: 5000 }), t1, t1);
    expect(parsed.stratum).toBe(2);
    expect(Math.abs(parsed.offsetMs - 5000)).toBeLessThan(50);
    expect(parsed.refId).toBe('192.0.2.1');
    expect(() => parseNtpReply(Buffer.alloc(10), 0, 0)).toThrow(/too short/);
  });

  test.each([
    [{}, 'up', /^Stratum 2, offset/],
    [{ skewMs: 4000 }, 'degraded', /differs .* by \+\d+ ms/],
    [{ leap: 3 }, 'degraded', /not synchronized/],
    [{ stratum: 0 }, 'down', /Kiss-o'-Death/],
  ])('server %j is %s', async (shape, outcome, message) => {
    const server = dgram.createSocket('udp4');
    server.on('message', (msg, rinfo) => server.send(reply(shape), rinfo.port, rinfo.address));
    const port = await listen(server, 'udp');
    const result = await runProbe({ type: 'ntp', host: '127.0.0.1', port, params: { maxOffsetMs: 1000 }, timeoutMs: 2000 }, local);
    expect(result.outcome).toBe(outcome);
    expect(result.message).toMatch(message);
  });

  test('no answer is down', async () => {
    const server = dgram.createSocket('udp4');
    const port = await listen(server, 'udp');
    const result = await runProbe({ type: 'ntp', host: '127.0.0.1', port, params: {}, timeoutMs: 200 }, local);
    expect(result).toMatchObject({ outcome: 'down', message: expect.stringMatching(/No NTP answer/) });
  });
});
