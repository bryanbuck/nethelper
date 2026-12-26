/**
 * Does the NetHelper server itself have a network (services/own-network.service.js)?
 * Lost only when no device at all has a route.
 */
jest.mock('../../src/utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() }));
jest.mock('../../src/services/alert.service', () => ({ raise: jest.fn(), clear: jest.fn() }));
const dgram = require('dgram');
const os = require('os');
const alertService = require('../../src/services/alert.service');
const logger = require('../../src/utils/logger');
const { OwnNetworkService, hasRoute, RECHECK_MS } = require('../../src/services/own-network.service');

let service;
let clock;
beforeEach(() => {
  service = new OwnNetworkService();
  clock = 1000000;
  service.now = () => clock;
  service.hasRoute = jest.fn(async () => true);
});
afterEach(() => jest.restoreAllMocks());

describe('the verdict', () => {
  test('one device with a route is enough, and it is not asked about the rest', async () => {
    service.hasRoute.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await service.check(['10.0.0.1', '10.0.0.2', '10.0.0.3'])).toBe(false);
    expect(service.hasRoute).toHaveBeenCalledTimes(2);
    expect(service.isLost()).toBe(false);
    expect(alertService.raise).not.toHaveBeenCalled();
  });

  test('no device has one: lost, one log line, one alert condition; then back', async () => {
    service.hasRoute.mockResolvedValue(false);
    expect(await service.check(['10.0.0.1', '10.0.0.2'])).toBe(true);
    clock += 60000;
    expect(await service.check(['10.0.0.1', '10.0.0.2'])).toBe(true);
    expect(service.isLost()).toBe(true);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(alertService.raise).toHaveBeenLastCalledWith('system.network-lost', expect.objectContaining({
      subjectKey: 'own-network', data: { since: new Date(1000000).toISOString() },
    }), { bump: false });

    service.hasRoute.mockResolvedValue(true);
    clock += 60000;
    expect(await service.check(['10.0.0.1'])).toBe(false);
    expect(service.isLost()).toBe(false);
    expect(alertService.clear).toHaveBeenCalledWith('system.network-lost', { subjectKey: 'own-network' });
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('back after 2 min'));
  });

  test('an alert left open by the previous process is cleared once', async () => {
    await service.check(['10.0.0.1']);
    await service.check(['10.0.0.1']);
    expect(alertService.clear).toHaveBeenCalledTimes(1);
  });

  test.each([[[]], [[null, undefined, '']], [['printer.example.com']], [['127.0.0.1', '::1']]])('nothing to judge by (%j): not lost', async (addresses) => {
    service.hasRoute.mockResolvedValue(false);
    expect(await service.check(addresses)).toBe(false);
    expect(alertService.raise).not.toHaveBeenCalled();
    expect(alertService.clear).not.toHaveBeenCalled();
  });

  test('a check that fails says nothing: not lost', async () => {
    service.hasRoute.mockRejectedValue(new Error('EMFILE'));
    expect(await service.check(['10.0.0.1'])).toBe(false);
  });

  test('recheck shares one answer for a moment, then asks again', async () => {
    await service.check(['10.0.0.1']);
    await Promise.all([service.recheck(), service.recheck()]);
    expect(service.hasRoute).toHaveBeenCalledTimes(1);
    clock += RECHECK_MS;
    service.hasRoute.mockResolvedValue(false);
    expect(await service.recheck()).toBe(true);
  });
});

describe('hasRoute', () => {
  /** A socket whose connect() ends as told; no real network is needed. */
  const fakeSocket = ({ code, source }) => {
    const socket = {
      once: jest.fn(), on: jest.fn(), removeAllListeners: jest.fn(), close: jest.fn(),
      address: () => ({ address: source }),
      connect: (_port, _ip, cb) => setImmediate(() => cb(code ? Object.assign(new Error(code), { code }) : undefined)),
    };
    jest.spyOn(dgram, 'createSocket').mockReturnValue(socket);
    return socket;
  };
  const interfaces = (...addresses) => jest.spyOn(os, 'networkInterfaces').mockReturnValue({ eth0: addresses.map((address) => ({ address })) });

  test('no route', async () => {
    interfaces('192.0.2.10');
    const socket = fakeSocket({ code: 'ENETUNREACH' });
    expect(await hasRoute('10.0.0.1')).toBe(false);
    expect(socket.close).toHaveBeenCalled();
  });
  test('a route out of a running interface', async () => {
    interfaces('192.0.2.10');
    fakeSocket({ source: '192.0.2.10' });
    expect(await hasRoute('10.0.0.1')).toBe(true);
  });
  test('a route left over from a static address whose cable is out', async () => {
    interfaces('172.17.0.1');
    fakeSocket({ source: '192.0.2.10' });
    expect(await hasRoute('10.0.0.1')).toBe(false);
  });
  test('any other error proves nothing', async () => {
    interfaces();
    fakeSocket({ code: 'EACCES' });
    expect(await hasRoute('10.0.0.1')).toBe(true);
  });
  test('IPv6, with a zone', async () => {
    interfaces('fe80::1');
    fakeSocket({ source: 'fe80::1%eth0' });
    expect(await hasRoute('fe80::2%eth0')).toBe(true);
    expect(dgram.createSocket).toHaveBeenCalledWith('udp6');
  });
});
