let mockNextError;
jest.mock('ssh2', () => {
  const { EventEmitter } = require('events');
  class Client extends EventEmitter {
    connect() { setImmediate(() => this.emit('error', mockNextError)); }
    end() {}
  }
  return { Client };
});

const NetconfClient = require('../../src/services/device-api/netconf-client');

const refused = () => Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:830'), { code: 'ECONNREFUSED' });
const client = (port) => new NetconfClient({ host: '10.0.0.1', port, username: 'u', password: 'p' });

describe('NetconfClient.connect: a closed NETCONF port', () => {
  test('a refused port 830 is NETCONF being off, so callers fall back', async () => {
    mockNextError = refused();
    await expect(client(830).connect()).rejects.toMatchObject({
      code: NetconfClient.NETCONF_UNAVAILABLE,
      message: expect.stringContaining('set system services netconf ssh'),
    });
  });

  test('a refused port 22 is SSH itself closed: a real failure', async () => {
    mockNextError = refused();
    const error = await client(22).connect().catch((e) => e);
    expect(error.code).toBeUndefined();
    expect(error.message).toContain('NETCONF connection failed');
  });

  test('an unreachable host is not NETCONF being off', async () => {
    mockNextError = Object.assign(new Error('connect EHOSTUNREACH 10.0.0.1:830'), { code: 'EHOSTUNREACH' });
    const error = await client(830).connect().catch((e) => e);
    expect(error.code).toBeUndefined();
  });
});
