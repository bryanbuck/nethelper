/**
 * discovery.service local subnets: the host's own interfaces (VLAN
 * subinterfaces included) are suggested and scanned by default; container and
 * VM bridges are not, and a container in Docker's bridge network suggests
 * nothing and asks for subnets.
 */
const os = require('os');

const mockPrisma = {
  discoveryScan: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }) => ({ id: 'scan1', ...data })) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/websocket/socket.handler', () => ({ getIO: () => ({ emit: jest.fn() }) }));
jest.mock('../../src/services/cloud-providers/cloud-provider-factory', () => ({ activeProviders: jest.fn() }));

const discoveryService = require('../../src/services/discovery.service');

const v4 = (address, cidr) => ({ family: 'IPv4', address, cidr, internal: false });
const INTERFACES = {
  lo: [{ family: 'IPv4', address: '127.0.0.1', cidr: '127.0.0.1/8', internal: true }],
  eth0: [v4('10.20.0.15', '10.20.0.15/24'), { family: 'IPv6', address: 'fe80::1', cidr: 'fe80::1/64', internal: false }],
  'eth0.30': [v4('10.30.0.15', '10.30.0.15/24')],
  ens19: [v4('192.168.50.4', '192.168.50.4/23'), v4('169.254.10.2', '169.254.10.2/16')],
  docker0: [v4('172.17.0.1', '172.17.0.1/16')],
  'br-3f2a9c81d0e4': [v4('172.18.0.1', '172.18.0.1/16')],
  veth1a2b3c4: [v4('172.18.0.5', '172.18.0.5/16')],
  virbr0: [v4('192.168.122.1', '192.168.122.1/24')],
};

let saved;
beforeEach(() => {
  saved = process.env.HOST_NETWORK;
  jest.spyOn(os, 'networkInterfaces').mockReturnValue(INTERFACES);
  mockPrisma.discoveryScan.create.mockClear();
});
afterEach(() => {
  if (saved === undefined) delete process.env.HOST_NETWORK;
  else process.env.HOST_NETWORK = saved;
  jest.restoreAllMocks();
});

test("the host's own subnets, VLAN subinterfaces included, without container/VM bridges or link-local", () => {
  delete process.env.HOST_NETWORK;
  expect(discoveryService.getLocalSubnets()).toEqual([
    { interface: 'eth0', subnet: '10.20.0.0/24' },
    { interface: 'eth0.30', subnet: '10.30.0.0/24' },
    { interface: 'ens19', subnet: '192.168.50.0/23' },
  ]);
});

test('a scan without subnets scans those', async () => {
  process.env.HOST_NETWORK = 'true';
  await discoveryService.createScan([], 'u1');
  expect(mockPrisma.discoveryScan.create.mock.calls[0][0].data.subnets)
    .toEqual(['10.20.0.0/24', '10.30.0.0/24', '192.168.50.0/23']);
});

test("in Docker's bridge network nothing is suggested and a scan without subnets is refused", async () => {
  process.env.HOST_NETWORK = 'false';
  expect(discoveryService.seesHostNetwork()).toBe(false);
  expect(discoveryService.getLocalSubnets()).toEqual([]);
  await expect(discoveryService.createScan([], 'u1')).rejects.toMatchObject({
    statusCode: 400,
    message: expect.stringMatching(/bridge network.*enter the subnets to scan/),
  });
  expect(mockPrisma.discoveryScan.create).not.toHaveBeenCalled();
  await discoveryService.createScan(['10.20.0.0/24'], 'u1');
  expect(mockPrisma.discoveryScan.create).toHaveBeenCalledTimes(1);
});

test('an invalid subnet is a 400', async () => {
  await expect(discoveryService.createScan(['10.0.0.0/8'], 'u1')).rejects.toMatchObject({ statusCode: 400 });
});
