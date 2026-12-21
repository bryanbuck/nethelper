/**
 * Checks that carry a secret: services/checks/check-secrets.js (stored
 * encrypted, masked, kept only for the same target, rotated), the web page
 * check's sign-in headers (never sent on to another host), and the RADIUS
 * Status-Server probe against a stand-in server on 127.0.0.1.
 */
const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');
const {
  protectParams, maskParams, revealParams, rotateParams, sameTarget, isStored,
} = require('../../src/services/checks/check-secrets');
const {
  runProbe, authHeaders, statusServerPacket, verifyRadiusReply,
} = require('../../src/services/checks/probes');

const local = { allowLocal: true };
const closers = [];
afterAll(async () => {
  for (const close of closers) await close();
});

const http1 = (params = {}) => ({
  type: 'http', deviceId: null, host: 'nas.example.test', port: 443, params: { scheme: 'https', authType: 'bearer', authSecret: '', ...params },
});

describe('check-secrets', () => {
  test('a typed secret is stored encrypted, masked on the way out, revealed for the probe', () => {
    const { params, missing } = protectParams(http1({ authSecret: 's3cret token' }), null);
    expect(missing).toBe(false);
    expect(isStored(params.authSecret)).toBe(true);
    expect(params.authSecret).not.toContain('s3cret');
    expect(maskParams('http', params).authSecret).toBe('***');
    expect(revealParams('http', params).authSecret).toBe('s3cret token');
  });

  test('*** keeps the stored secret for the same target only', () => {
    const current = { ...http1(), params: protectParams(http1({ authSecret: 'abc' }), null).params };
    const kept = protectParams(http1({ authSecret: '***' }), current);
    expect(kept).toMatchObject({ kept: true, missing: false });
    expect(kept.params.authSecret).toBe(current.params.authSecret);
    // Another host, port, scheme or device: typed again
    for (const change of [{ host: 'evil.example.test' }, { port: 8443 }, { deviceId: 'd1' }]) {
      expect(protectParams({ ...http1({ authSecret: '***' }), ...change }, current)).toMatchObject({ missing: true, targetChanged: true });
    }
    expect(protectParams(http1({ authSecret: '***', scheme: 'http' }), current)).toMatchObject({ missing: true });
    // A ciphertext from the client is never trusted
    expect(protectParams({ ...http1({ authSecret: current.params.authSecret }), host: 'evil.example.test' }, current)).toMatchObject({ missing: true });
  });

  test('sameTarget compares type, device, host, port and a web page\'s scheme', () => {
    expect(sameTarget(http1(), http1())).toBe(true);
    expect(sameTarget(http1(), { ...http1(), type: 'radius' })).toBe(false);
    expect(sameTarget(null, http1())).toBe(false);
  });

  test('rotateParams re-encrypts the stored secret; types without one are left', () => {
    const { params } = protectParams({ type: 'radius', host: 'r', port: 1812, params: { secret: 'shared' } }, null);
    const next = rotateParams('radius', params, (c) => `${c}x`);
    expect(next.secret).toBe(`${params.secret}x`);
    expect(rotateParams('tcp', {}, () => 'x')).toBeNull();
    expect(rotateParams('radius', { secret: '' }, () => 'x')).toBeNull();
  });
});

describe('web page sign-in', () => {
  test('authHeaders: basic, bearer, a custom header, none', () => {
    expect(authHeaders({ authType: 'basic', authUser: 'admin', authSecret: 'pw' })).toEqual({ Authorization: `Basic ${Buffer.from('admin:pw').toString('base64')}` });
    expect(authHeaders({ authType: 'bearer', authSecret: 't' })).toEqual({ Authorization: 'Bearer t' });
    expect(authHeaders({ authType: 'header', authHeader: 'X-API-Key', authSecret: 'k' })).toEqual({ 'X-API-Key': 'k' });
    expect(authHeaders({ authType: 'none', authSecret: 'k' })).toEqual({});
  });

  let port;
  const seen = [];
  beforeAll(async () => {
    const server = http.createServer((req, res) => {
      seen.push({ host: req.headers.host, url: req.url, key: req.headers['x-api-key'] || null });
      if (req.url === '/away') {
        // To the same server under another name: another host as far as the check knows
        res.writeHead(302, { Location: `http://localhost:${port}/landed` });
        return res.end();
      }
      if (req.url === '/near') {
        res.writeHead(302, { Location: '/landed' });
        return res.end();
      }
      if (req.headers['x-api-key'] !== 'k3y') {
        res.writeHead(401);
        return res.end();
      }
      return res.end('status: ok');
    });
    port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
    closers.push(() => new Promise((r) => server.close(() => r())));
  });
  const web = (params) => runProbe({
    type: 'http',
    host: '127.0.0.1',
    port,
    timeoutMs: 2000,
    params: {
      scheme: 'http', path: '/', expectStatus: '200', authType: 'header', authHeader: 'X-API-Key', authSecret: 'k3y', ...params,
    },
  }, local);

  test('the page behind the key loads; a wrong key says the sign-in was refused', async () => {
    expect(await web({ keyword: 'status: ok' })).toMatchObject({ outcome: 'up' });
    expect(await web({ authSecret: 'nope' })).toMatchObject({ outcome: 'down', message: 'HTTP 401 (expected 200): the sign-in was refused' });
  });

  test('the key follows a redirect on the same host, never to another one', async () => {
    seen.length = 0;
    await web({ path: '/near', followRedirects: true });
    expect(seen.map((s) => [s.url, s.key])).toEqual([['/near', 'k3y'], ['/landed', 'k3y']]);
    seen.length = 0;
    const result = await web({ path: '/away', followRedirects: true });
    expect(seen.map((s) => [s.url, s.key])).toEqual([['/away', 'k3y'], ['/landed', null]]);
    expect(result).toMatchObject({ outcome: 'down', message: expect.stringMatching(/sign-in was refused/) });
    expect(JSON.stringify(result)).not.toContain('k3y');
  });
});

describe('RADIUS Status-Server', () => {
  const SECRET = 'testing123';
  const md5 = (...parts) => crypto.createHash('md5').update(Buffer.concat(parts)).digest();

  /** A reply as a RADIUS server signs it (with a Message-Authenticator when asked). */
  function signedReply(request, { code = 2, secret = SECRET, withMa = true } = {}) {
    const authenticator = request.subarray(4, 20);
    const attrs = withMa ? Buffer.concat([Buffer.from([80, 18]), Buffer.alloc(16)]) : Buffer.alloc(0);
    const reply = Buffer.concat([Buffer.from([code, request[1], 0, 0]), Buffer.alloc(16), attrs]);
    reply.writeUInt16BE(reply.length, 2);
    if (withMa) {
      const forMa = Buffer.from(reply);
      authenticator.copy(forMa, 4);
      crypto.createHmac('md5', secret).update(forMa).digest().copy(reply, 22);
    }
    md5(reply.subarray(0, 4), authenticator, reply.subarray(20), Buffer.from(secret)).copy(reply, 4);
    return reply;
  }

  test('the request is a Status-Server with a valid Message-Authenticator', () => {
    const { packet } = statusServerPacket(SECRET, { id: 7, authenticator: Buffer.alloc(16, 1) });
    expect(packet[0]).toBe(12);
    expect(packet[1]).toBe(7);
    expect(packet.readUInt16BE(2)).toBe(packet.length);
    const zeroed = Buffer.from(packet);
    zeroed.fill(0, packet.length - 16);
    expect(crypto.createHmac('md5', SECRET).update(zeroed).digest()).toEqual(packet.subarray(packet.length - 16));
  });

  test('verifyRadiusReply: a signed answer passes, another secret does not', () => {
    const request = statusServerPacket(SECRET, { id: 9, authenticator: crypto.randomBytes(16) });
    expect(verifyRadiusReply(signedReply(request.packet), { ...request, secret: SECRET })).toEqual({ code: 2 });
    expect(() => verifyRadiusReply(signedReply(request.packet, { secret: 'other' }), { ...request, secret: SECRET })).toThrow(/unsigned/);
    expect(() => verifyRadiusReply(signedReply(request.packet, { withMa: false }), { ...request, id: 10, secret: SECRET })).toThrow(/another request/);
  });

  async function server(behave) {
    const socket = dgram.createSocket('udp4');
    socket.on('message', (msg, rinfo) => {
      const reply = behave(msg);
      if (reply) socket.send(reply, rinfo.port, rinfo.address);
    });
    const port = await new Promise((resolve) => socket.bind(0, '127.0.0.1', () => resolve(socket.address().port)));
    closers.push(() => new Promise((r) => socket.close(r)));
    return port;
  }
  const probe = (port, secret = SECRET, timeoutMs = 2000) => runProbe({
    type: 'radius', host: '127.0.0.1', port, params: { secret }, timeoutMs,
  }, local);

  test('Access-Accept is up; Access-Reject degraded; a reply signed otherwise is down', async () => {
    expect(await probe(await server((m) => signedReply(m)))).toMatchObject({ outcome: 'up', message: expect.stringMatching(/^Access-Accept in/) });
    expect(await probe(await server((m) => signedReply(m, { code: 3 })))).toMatchObject({ outcome: 'degraded' });
    expect(await probe(await server((m) => signedReply(m, { secret: 'wrong' })))).toMatchObject({ outcome: 'down', message: expect.stringMatching(/not signed with this shared secret/) });
  });

  test('no answer names the likely causes; no secret is refused', async () => {
    expect(await probe(await server(() => null), SECRET, 200)).toMatchObject({ outcome: 'down', message: expect.stringMatching(/check the shared secret/) });
    expect(await probe(1812, '')).toMatchObject({ outcome: 'down', message: 'No shared secret set' });
  });
});
