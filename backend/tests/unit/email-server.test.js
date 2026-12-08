/**
 * The mail server (services/email-server.service.js): the environment wins
 * over the saved row, the password is encrypted and masked (a blank or
 * masked value keeps it), the card's unsaved fields can be checked, and SMTP
 * failures say what to change.
 */
const mockVerify = jest.fn(async () => true);
const mockSendMail = jest.fn(async () => ({ messageId: 'm1' }));
jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({ verify: mockVerify, sendMail: mockSendMail, close: jest.fn() })),
}));
const mockPrisma = {
  emailServerConfig: {
    findFirst: jest.fn(async () => null),
    create: jest.fn(async ({ data }) => ({ id: 'e1', ...data })),
    update: jest.fn(async ({ data }) => ({ id: 'e1', ...data })),
    deleteMany: jest.fn(async () => ({ count: 1 })),
  },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const nodemailer = require('nodemailer');
const encryption = require('../../src/utils/encryption');
const emailServer = require('../../src/services/email-server.service');
const { explainSmtpError, fromEnv, transportOptions } = require('../../src/services/email-server.service');

const SMTP_KEYS = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];
let savedEnv;
beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.emailServerConfig.findFirst.mockReset().mockResolvedValue(null);
  savedEnv = Object.fromEntries(SMTP_KEYS.map((k) => [k, process.env[k]]));
  for (const k of SMTP_KEYS) delete process.env[k];
  emailServer.invalidate();
});
afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  emailServer.invalidate();
});

const storedRow = (over = {}) => ({
  id: 'e1', host: 'smtp.gmail.com', port: 587, security: 'starttls', username: 'me@gmail.com',
  password: encryption.encrypt('app-pass'), fromAddress: null, ...over,
});

describe('where the settings come from', () => {
  test('nothing set: no source', async () => {
    await expect(emailServer.get()).resolves.toEqual({ source: null, config: null });
  });

  test('a saved row, password masked, From defaulting to the login', async () => {
    mockPrisma.emailServerConfig.findFirst.mockResolvedValueOnce(storedRow());
    const { source, config } = await emailServer.get();
    expect(source).toBe('settings');
    expect(config).toMatchObject({ host: 'smtp.gmail.com', password: '***', sendsFrom: 'me@gmail.com' });
    expect(JSON.stringify(config)).not.toContain('app-pass');
  });

  test('SMTP_HOST wins, and the card cannot save or remove', async () => {
    Object.assign(process.env, { SMTP_HOST: 'relay.local', SMTP_PORT: '465', SMTP_PASS: 'x' });
    mockPrisma.emailServerConfig.findFirst.mockResolvedValue(storedRow());
    await expect(emailServer.get()).resolves.toMatchObject({ source: 'environment', config: { host: 'relay.local', security: 'tls', password: '***' } });
    await expect(emailServer.save({ host: 'smtp.example.com' })).rejects.toMatchObject({ statusCode: 409 });
    await expect(emailServer.remove()).rejects.toMatchObject({ statusCode: 409 });
  });

  test('environment security: SMTP_SECURE, else TLS on 465 only', () => {
    expect(fromEnv({ SMTP_HOST: 'h' })).toMatchObject({ port: 587, security: 'auto' });
    expect(fromEnv({ SMTP_HOST: 'h', SMTP_PORT: '465' })).toMatchObject({ security: 'tls' });
    expect(fromEnv({ SMTP_HOST: 'h', SMTP_PORT: '465', SMTP_SECURE: 'false' })).toMatchObject({ security: 'auto' });
    expect(fromEnv({})).toBeNull();
  });

  test('transport options per security mode', () => {
    expect(transportOptions({ host: 'h', port: 587, security: 'starttls' })).toMatchObject({ secure: false, requireTLS: true });
    expect(transportOptions({ host: 'h', port: 465, security: 'tls' })).toMatchObject({ secure: true });
    const relay = transportOptions({ host: 'h', port: 25, security: 'auto' });
    expect(relay).not.toHaveProperty('requireTLS');
    expect(relay).not.toHaveProperty('auth');
  });
});

describe('save', () => {
  test('encrypts the password; a masked or blank one keeps the stored value', async () => {
    await emailServer.save({ host: 'smtp.gmail.com', port: 587, security: 'starttls', username: 'me@gmail.com', password: 'app-pass' }, 'u1');
    const created = mockPrisma.emailServerConfig.create.mock.calls[0][0].data;
    expect(created.password).not.toBe('app-pass');
    expect(encryption.decrypt(created.password)).toBe('app-pass');
    expect(created.updatedById).toBe('u1');

    mockPrisma.emailServerConfig.findFirst.mockResolvedValue(storedRow());
    emailServer.invalidate();
    for (const password of ['***', '', undefined]) {
      await emailServer.save({ host: 'smtp.gmail.com', username: 'me@gmail.com', password });
      const data = mockPrisma.emailServerConfig.update.mock.calls.at(-1)[0].data;
      expect(encryption.decrypt(data.password)).toBe('app-pass');
    }
  });

  test('the stored password stays with its server: a new host needs it typed again', async () => {
    mockPrisma.emailServerConfig.findFirst.mockResolvedValue(storedRow());
    emailServer.invalidate();
    for (const password of ['***', '', undefined]) {
      await expect(emailServer.save({ host: 'mail.attacker.example', username: 'me@gmail.com', password }))
        .rejects.toThrow(/enter its password again/);
    }
    // The same host in other letters is the same server.
    await emailServer.save({ host: 'SMTP.gmail.com', username: 'me@gmail.com', password: '***' });
    expect(encryption.decrypt(mockPrisma.emailServerConfig.update.mock.calls.at(-1)[0].data.password)).toBe('app-pass');
    // A new host with a typed password is fine.
    await emailServer.save({ host: 'smtp.office365.com', username: 'me@example.com', password: 'other' });
    expect(encryption.decrypt(mockPrisma.emailServerConfig.update.mock.calls.at(-1)[0].data.password)).toBe('other');
  });

  test('no username means no password', async () => {
    await emailServer.save({ host: 'relay.local', port: 25, security: 'auto', password: 'ignored' });
    expect(mockPrisma.emailServerConfig.create.mock.calls[0][0].data).toMatchObject({ username: null, password: null });
  });

  test.each([
    [{}, /host is required/],
    [{ host: 'bad host!' }, /not a host/],
    [{ host: 'h', port: 70000 }, /port/],
    [{ host: 'h', security: 'ssl' }, /Security/],
    [{ host: 'h', from: 'not-an-address' }, /not an email address/],
  ])('refuses %j', async (fields, message) => {
    await expect(emailServer.save(fields)).rejects.toThrow(message);
  });

  test('a From with a display name is accepted', async () => {
    await emailServer.save({ host: 'h', from: 'NetHelper <nh@example.com>' });
    expect(mockPrisma.emailServerConfig.create.mock.calls[0][0].data.fromAddress).toBe('NetHelper <nh@example.com>');
  });
});

describe('verify and send a test', () => {
  test("checks the card's unsaved fields, with the stored password when left masked", async () => {
    mockPrisma.emailServerConfig.findFirst.mockResolvedValue(storedRow());
    await expect(emailServer.verify({ host: 'smtp.gmail.com', port: 587, security: 'starttls', username: 'me@gmail.com', password: '***' }))
      .resolves.toEqual({ ok: true, sendsFrom: 'me@gmail.com' });
    expect(nodemailer.createTransport.mock.calls[0][0].auth).toEqual({ user: 'me@gmail.com', pass: 'app-pass' });
  });

  test("an unsaved new host never gets the stored password", async () => {
    mockPrisma.emailServerConfig.findFirst.mockResolvedValue(storedRow());
    await expect(emailServer.verify({ host: 'mail.attacker.example', port: 25, security: 'auto', username: 'me@gmail.com', password: '***' }))
      .rejects.toThrow(/enter its password again/);
    await expect(emailServer.sendTest('me@example.com', { host: 'mail.attacker.example', username: 'me@gmail.com' }))
      .rejects.toThrow(/enter its password again/);
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
  });

  test('long addresses are refused quickly (no slow regex on a huge value)', async () => {
    const huge = `!@!.${'!.'.repeat(30000)} `;
    const started = Date.now();
    await expect(emailServer.sendTest(huge)).rejects.toThrow(/Enter the address/);
    await expect(emailServer.save({ host: 'h', from: `<${'<a'.repeat(30000)}` })).rejects.toThrow(/not an email address/);
    expect(Date.now() - started).toBeLessThan(200);
  });

  test('nothing saved and no fields: says so', async () => {
    await expect(emailServer.verify()).rejects.toThrow(/No mail server/);
  });

  test('a refused login comes back in plain words, never as a thrown error', async () => {
    mockPrisma.emailServerConfig.findFirst.mockResolvedValue(storedRow());
    mockVerify.mockRejectedValueOnce(Object.assign(new Error('Invalid login: 535-5.7.8 Username and Password not accepted'), { code: 'EAUTH', responseCode: 535 }));
    const result = await emailServer.verify();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/refused the login.*app password/);
    expect(result.error).not.toContain('app-pass');
  });

  test('sends to the address given, from the login', async () => {
    mockPrisma.emailServerConfig.findFirst.mockResolvedValue(storedRow());
    await expect(emailServer.sendTest('ops@example.com')).resolves.toMatchObject({ ok: true });
    expect(mockSendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'ops@example.com', from: 'me@gmail.com', subject: '[Test] NetHelper email settings' }));
    await expect(emailServer.sendTest('nope')).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('explainSmtpError', () => {
  const gmail = { host: 'smtp.gmail.com', port: 587, security: 'starttls', username: 'me@gmail.com' };
  const o365 = { host: 'smtp.office365.com', port: 587, security: 'starttls', username: 'me@contoso.com' };
  const relay = { host: 'mail.lan', port: 25, security: 'auto' };
  const err = (message, extra = {}) => Object.assign(new Error(message), extra);

  test.each([
    ['Gmail 535', err('Invalid login: 535', { code: 'EAUTH', responseCode: 535 }), gmail, /app password.*apppasswords/],
    ['Microsoft 535', err('Invalid login: 535 5.7.139', { code: 'EAUTH', responseCode: 535 }), o365, /Authenticated SMTP/],
    ['login refused, other host', err('Invalid login', { code: 'EAUTH' }), { ...relay, username: 'u' }, /Check the username and password/],
    ['530 needs a login', err('530', { responseCode: 530, response: '530 5.7.0 Authentication Required' }), relay, /needs a login/],
    ['From refused', err('Mail command failed', { responseCode: 553, command: 'MAIL FROM', response: '553 not owned' }), gmail, /From address me@gmail.com/],
    ['recipient refused', err('Recipient command failed', { responseCode: 550, command: 'RCPT TO' }), gmail, /refused a recipient/],
    ['unknown host', err('getaddrinfo ENOTFOUND smtp.gmial.com', { code: 'EDNS' }), { ...gmail, host: 'smtp.gmial.com' }, /could not be found/],
    ['refused', err('connect ECONNREFUSED 10.0.0.1:587', { code: 'ESOCKET' }), gmail, /Nothing accepted the connection/],
    ['TLS on a STARTTLS port', err('ssl3_get_record:wrong version number', { code: 'ESOCKET' }), { ...gmail, security: 'tls' }, /Choose STARTTLS/],
    ['STARTTLS on a TLS port', err('Greeting never received', { code: 'ETIMEDOUT' }), { ...gmail, port: 465 }, /choose TLS/],
    ['STARTTLS on 465, as Gmail answers it', err('Connection closed unexpectedly', { code: 'ECONNECTION' }), { ...gmail, port: 465 }, /choose TLS/],
    ['no STARTTLS offered', err('Can\'t upgrade connection to STARTTLS'), { ...relay, security: 'starttls' }, /doesn't offer STARTTLS/],
    ['bad certificate', err('self-signed certificate', { code: 'ESOCKET' }), relay, /certificate isn't trusted/],
    ['timeout', err('Connection timeout', { code: 'ETIMEDOUT' }), relay, /didn't answer in time/],
  ])('%s', (name, error, config, expected) => {
    expect(explainSmtpError(error, config)).toMatch(expected);
  });

  test("keeps the server's words", () => {
    const text = explainSmtpError(err('x', { code: 'EAUTH', response: '535-5.7.8 Username and Password not accepted' }), gmail);
    expect(text).toContain('the server said: 535-5.7.8');
  });
});
