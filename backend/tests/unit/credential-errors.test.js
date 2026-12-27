/**
 * The clients' sign-in errors are recognized afterwards from their text
 * (PortReadState.error), so each real client is made to fail here.
 */
const { EventEmitter } = require('events');

const mockConnect = jest.fn();
jest.mock('ssh2', () => ({
  Client: class extends require('events').EventEmitter {
    connect() { mockConnect(this); }

    end() {}

    destroy() {}
  },
}));
jest.mock('axios', () => ({ post: jest.fn() }));
const axios = require('axios');
const { credentialProblem, enableRefusedMessage } = require('../../src/utils/credential-errors');
const CXSwitchAPI = require('../../src/services/device-api/cx-switch-api');
const NetconfClient = require('../../src/services/device-api/netconf-client');
const sshDeviceService = require('../../src/services/ssh-device.service');

const LOGIN = { username: 'nethelper', password: 'wrong' };
const device = { id: 'd1', name: 'Sw', ipAddress: '192.0.2.4', type: 'switch', vendor: 'aruba', platform: 'aos-s' };
const failWith = (over) => mockConnect.mockImplementation((conn) => setImmediate(() => {
  expect(conn).toBeInstanceOf(EventEmitter);
  conn.emit('error', Object.assign(new Error('All configured authentication methods failed'), over));
}));
const problemOf = (promise) => promise.then(() => 'no error', (error) => credentialProblem(error.message));

const ssh = (credentials) => sshDeviceService.getClientTables(device, credentials);
const netconf = (credentials) => new NetconfClient({ host: device.ipAddress, port: 830, ...credentials }).connect();

test('a rejected login is recognized from every client', async () => {
  axios.post.mockResolvedValue({ status: 401, statusText: 'Unauthorized', data: 'Login failed.', headers: {} });
  expect(await problemOf(new CXSwitchAPI(device, LOGIN).login())).toBe('rejected');
  failWith({ level: 'client-authentication' });
  expect(await problemOf(ssh(LOGIN))).toBe('rejected');
  expect(await problemOf(netconf(LOGIN))).toBe('rejected');
});

test('a credential without a password is incomplete', async () => {
  expect(await problemOf(ssh({ apiKey: 'k' }))).toBe('incomplete');
  expect(await problemOf(netconf({}))).toBe('incomplete');
});

test('a refused enable secret has its own code; other failures have none', async () => {
  expect(credentialProblem(enableRefusedMessage('% Access denied'))).toBe('enable-refused');
  failWith({ level: 'client-timeout' });
  expect(await problemOf(ssh(LOGIN))).toBeNull();
  for (const text of [null, '', 'connect ETIMEDOUT 192.0.2.4:22', 'Login failed with status 503: busy']) expect(credentialProblem(text)).toBeNull();
});
