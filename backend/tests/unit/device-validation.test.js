const express = require('express');
const request = require('supertest');
const { validateDevice } = require('../../src/middleware/validation.middleware');

const ID = 'b48dcfc0-06f2-466e-8cb8-0eef143294ca';

const app = express();
app.use(express.json());
app.put('/devices/:deviceId', validateDevice.update, (req, res) => res.json({ ok: true }));

const put = (body) => request(app).put(`/devices/${ID}`).send(body);

describe('device update validation', () => {
  it.each(['4c4ab4004080', '4C:4A:B4:00:40:80', '4c-4a-b4-00-40-80', '4c4a.b400.4080'])(
    'accepts MAC %s',
    async (macAddress) => {
      expect((await put({ macAddress })).status).toBe(200);
    },
  );

  it.each(['', null])('accepts an empty MAC (%p)', async (macAddress) => {
    expect((await put({ macAddress })).status).toBe(200);
  });

  it('rejects a malformed MAC and says why', async () => {
    const res = await put({ macAddress: '4c:4a-b4:00:40:80' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid MAC address');
  });
});

describe('device update validation: optional fields', () => {
  it.each(['', null])('accepts a blank IP address (%p): a cloud device may have none', async (ipAddress) => {
    expect((await put({ ipAddress })).status).toBe(200);
  });

  it('rejects a malformed IP address', async () => {
    const res = await put({ ipAddress: '10.0.0' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid IP address');
  });

  it.each(['', null])('accepts a blank location (%p)', async (location) => {
    expect((await put({ location })).status).toBe(200);
  });

  it('the SSH config-backup opt-in is a boolean', async () => {
    expect((await put({ sshConfigBackup: true })).status).toBe(200);
    expect((await put({ sshConfigBackup: false })).status).toBe(200);
    const res = await put({ sshConfigBackup: 'maybe' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('sshConfigBackup must be true or false');
  });
});

describe('length and character limits added for 0.9.1', () => {
  const { validateDiscovery, validateApiCredential } = require('../../src/middleware/validation.middleware');
  const limits = express();
  limits.use(express.json());
  limits.post('/discovery/watch', validateDiscovery.watch, (req, res) => res.json({ ok: true }));
  limits.post('/credentials', validateApiCredential.create, (req, res) => res.json({ ok: true }));

  it('a location is at most 255 characters, on devices and on discovery Watch', async () => {
    expect((await put({ location: 'x'.repeat(255) })).status).toBe(200);
    expect((await put({ location: 'x'.repeat(256) })).body.error).toMatch(/Location is at most 255/);
    const watch = (location) => request(limits).post('/discovery/watch').send({ ids: [ID], category: 'printer', location });
    expect((await watch('Floor 2')).status).toBe(200);
    expect((await watch('x'.repeat(5000))).status).toBe(400);
  });

  it('an enable secret cannot carry a line break into the CLI session', async () => {
    const create = (enableSecret) => request(limits).post('/credentials').send({ name: 'c', type: 'switch', enableSecret });
    expect((await create('en4ble!')).status).toBe(200);
    for (const bad of ['en4ble\nreload', 'a\rb', 'a\u0000b']) {
      const res = await create(bad);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/enable secret cannot contain/);
    }
  });
});
