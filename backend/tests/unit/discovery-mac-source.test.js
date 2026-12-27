/**
 * discovery.service: each scanned host records where its MAC came from (the
 * sweep, the server's neighbor table, Port Identity, a cloud match by IP), and
 * a host without one records why (constants/discovery.js).
 */
const os = require('os');

const mockExecFile = jest.fn();
jest.mock('child_process', () => ({ execFile: (...args) => mockExecFile(...args) }));

const mockPrisma = {
  discoveryScan: {
    findUnique: jest.fn(),
    update: jest.fn(async ({ data }) => ({ id: 'scan1', ...data })),
  },
  device: { findMany: jest.fn(async () => []) },
  discoveredDevice: { createMany: jest.fn(async () => ({ count: 0 })) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/websocket/socket.handler', () => ({ getIO: () => ({ emit: jest.fn() }) }));
jest.mock('../../src/services/cloud-providers/cloud-provider-factory', () => ({ activeProviders: jest.fn(async () => []) }));
jest.mock('../../src/services/watched-device.service', () => ({
  macCandidatesByIp: jest.fn(async () => new Map()),
  followFromScan: jest.fn(async () => 0),
}));
jest.mock('../../src/services/ports/port-client-config.service', () => ({
  getRow: jest.fn(async () => null),
  effective: jest.fn(() => ({ enabled: true })),
}));

const CloudProviderFactory = require('../../src/services/cloud-providers/cloud-provider-factory');
const watched = require('../../src/services/watched-device.service');
const portConfig = require('../../src/services/ports/port-client-config.service');
const discoveryService = require('../../src/services/discovery.service');
const { MAC_SOURCES, MAC_MISSING_REASONS } = require('../../src/constants/discovery');

const SWEEP_LOCAL = [
  'Nmap scan report for 10.20.0.2',
  'MAC Address: 00:0B:86:AA:BB:01 (Aruba)',
  'Nmap scan report for 10.20.0.3',
  'Nmap scan report for 10.20.0.4',
  'Host is up.',
  'Nmap scan report for 10.20.0.15',
].join('\n');
const SWEEP_ROUTED = [
  'Nmap scan report for 10.50.0.7',
  'Nmap scan report for 10.50.0.8',
  'Nmap scan report for 10.50.0.9',
  'Nmap scan report for 10.50.0.10',
].join('\n');
const NEIGHBORS = '10.20.0.3 dev eth0 lladdr 00:0b:86:aa:bb:03 REACHABLE\n';

function stubCommands() {
  mockExecFile.mockImplementation((cmd, args, opts, cb) => {
    if (cmd === 'ip') return cb(null, { stdout: NEIGHBORS, stderr: '' });
    if (cmd === 'nmap' && args[0] === '-sn') {
      const subnet = args[args.length - 1];
      return cb(null, { stdout: subnet.startsWith('10.20.') ? SWEEP_LOCAL : SWEEP_ROUTED, stderr: '' });
    }
    return cb(null, { stdout: '', stderr: '' }); // fingerprint: nothing open
  });
}

async function scan() {
  mockPrisma.discoveryScan.findUnique.mockResolvedValue({ id: 'scan1', subnets: ['10.20.0.0/24', '10.50.0.0/24'] });
  mockPrisma.discoveredDevice.createMany.mockClear();
  await discoveryService.runScan('scan1');
  const rows = mockPrisma.discoveredDevice.createMany.mock.calls[0][0].data;
  return Object.fromEntries(rows.map((r) => [r.ipAddress, r]));
}

let savedHostNetwork;
beforeEach(() => {
  savedHostNetwork = process.env.HOST_NETWORK;
  delete process.env.HOST_NETWORK;
  stubCommands();
  jest.spyOn(os, 'networkInterfaces').mockReturnValue({
    eth0: [{ family: 'IPv4', address: '10.20.0.15', cidr: '10.20.0.15/24', mac: '00:50:56:00:00:15', internal: false }],
  });
  watched.macCandidatesByIp.mockResolvedValue(new Map([
    ['10.50.0.7', new Set(['00:11:22:33:44:07'])],
    ['10.50.0.8', new Set(['00:11:22:33:44:08', '00:11:22:33:44:09'])],
  ]));
  CloudProviderFactory.activeProviders.mockResolvedValue([{
    id: 'int1', providerType: 'aruba_central', label: 'Central',
    listInventory: async () => [{ serial: 'CN1', name: 'ap-1', type: 'access_point', vendor: 'aruba', ipAddress: '10.50.0.9', macAddress: 'AA:BB:CC:00:00:09' }],
  }]);
  portConfig.effective.mockReturnValue({ enabled: true });
});
afterEach(() => {
  if (savedHostNetwork === undefined) delete process.env.HOST_NETWORK;
  else process.env.HOST_NETWORK = savedHostNetwork;
  jest.restoreAllMocks();
});

test('each MAC names its source', async () => {
  const rows = await scan();
  expect(rows['10.20.0.2']).toMatchObject({ macAddress: '00:0b:86:aa:bb:01', macSource: 'nmap', macMissing: null });
  expect(rows['10.20.0.3']).toMatchObject({ macAddress: '00:0b:86:aa:bb:03', macSource: 'neighbor-table', macMissing: null });
  expect(rows['10.50.0.7']).toMatchObject({ macAddress: '00:11:22:33:44:07', macSource: 'port-identity', macMissing: null });
});

test('the server itself takes the MAC of its own interface: its ARP table never lists it', async () => {
  const rows = await scan();
  expect(rows['10.20.0.15']).toMatchObject({ macAddress: '00:50:56:00:00:15', macSource: 'this-server', macMissing: null });
});

test('a routed host matched by IP in a cloud takes the cloud MAC', async () => {
  const rows = await scan();
  expect(rows['10.50.0.9']).toMatchObject({
    macAddress: 'aa:bb:cc:00:00:09', macSource: 'cloud', macMissing: null, centralSerial: 'CN1', matchedVendor: 'aruba',
  });
});

test('a host without a MAC says why', async () => {
  const rows = await scan();
  expect(rows['10.20.0.4']).toMatchObject({ macAddress: null, macSource: null, macMissing: 'no-arp-entry' });
  expect(rows['10.50.0.8']).toMatchObject({ macAddress: null, macMissing: 'several-macs' });
  expect(rows['10.50.0.10']).toMatchObject({ macAddress: null, macMissing: 'routed' });
});

test('routed with Port Identity off, and Docker bridge network', async () => {
  portConfig.effective.mockReturnValue({ enabled: false });
  let rows = await scan();
  expect(rows['10.50.0.10'].macMissing).toBe('collection-off');

  process.env.HOST_NETWORK = 'false';
  rows = await scan();
  expect(rows['10.20.0.4'].macMissing).toBe('bridge-network');
  expect(rows['10.50.0.10'].macMissing).toBe('bridge-network');
});

test('a cloud MAC finds the inventory device by MAC', async () => {
  mockPrisma.device.findMany.mockResolvedValueOnce([{ id: 'd9', serial: null, ipAddress: '10.9.9.9', macAddress: 'AA-BB-CC-00-00-09' }]);
  const rows = await scan();
  expect(rows['10.50.0.9']).toMatchObject({ existingDeviceId: 'd9', conflictType: 'mac_conflict' });
});

test('stored values come from the constant lists', async () => {
  const rows = Object.values(await scan());
  for (const r of rows) {
    if (r.macSource) expect(MAC_SOURCES).toContain(r.macSource);
    if (r.macMissing) expect(MAC_MISSING_REASONS).toContain(r.macMissing);
  }
});
