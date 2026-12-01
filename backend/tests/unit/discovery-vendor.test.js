/**
 * discovery.service vendor matching: OUIs and cloud inventory matches name
 * the vendor (Aruba, Juniper or Cisco), and an import keeps it.
 */
const mockPrisma = {
  discoveredDevice: { findUnique: jest.fn(), update: jest.fn(async () => ({})) },
  device: { findFirst: jest.fn(async () => null), create: jest.fn(async ({ data }) => ({ id: 'new', ...data })) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/websocket/socket.handler', () => ({ getIO: () => ({ emit: jest.fn() }) }));
jest.mock('../../src/services/cloud-providers/cloud-provider-factory', () => ({ activeProviders: jest.fn() }));

const CloudProviderFactory = require('../../src/services/cloud-providers/cloud-provider-factory');
const discoveryService = require('../../src/services/discovery.service');

test('OUIs name Aruba, Juniper and Mist hardware', () => {
  expect(discoveryService.lookupVendorId('00:0b:86:11:22:33')).toBe('aruba');
  expect(discoveryService.lookupVendorId('4c4ab4004080')).toBe('juniper');
  expect(discoveryService.lookupVendor('a8-f7-d9-00-60-0b')).toBe('Juniper Mist');
  expect(discoveryService.lookupVendorId('02:00:00:00:00:01')).toBeNull();
});

test('the IEEE table names Cisco and Juniper beyond the curated list; Linksys stays unmatched', () => {
  expect(discoveryService.lookupVendorId('00:00:0c:11:22:33')).toBe('cisco');
  expect(discoveryService.lookupVendorId('00:18:0a:11:22:33')).toBe('cisco'); // Cisco Meraki
  const linksys = require('fs').readFileSync(require('path').join(__dirname, '../../src/data/oui.tsv'), 'utf8')
    .split('\n').find((l) => l.endsWith('\tCisco-Linksys')).split('\t')[0];
  expect(discoveryService.lookupVendorId(`${linksys}000000`.slice(0, 12))).toBeNull();
});

test('an imported switch gets its vendor\'s likely platform; Meraki, Mist and Aruba get none', () => {
  const s = (matchedVendor, vendor) => discoveryService.suggestPlatform({ matchedVendor, vendor }, 'switch');
  expect(s('cisco', 'Cisco')).toBe('ios-xe');
  expect(s('cisco', 'Cisco Meraki')).toBeNull();
  expect(s('juniper', 'Juniper Networks')).toBe('junos');
  expect(s('juniper', 'Juniper Mist')).toBeNull();
  expect(s('aruba', 'Aruba')).toBeNull();
  expect(discoveryService.suggestPlatform({ matchedVendor: 'cisco', vendor: 'Cisco' }, 'access_point')).toBeNull();
});

test('importing a Cisco switch found by its OUI stores vendor cisco and platform ios-xe', async () => {
  mockPrisma.device.create.mockClear();
  mockPrisma.discoveredDevice.findUnique.mockResolvedValue({
    id: 'dd3', scanId: 's1', status: 'new', ipAddress: '192.168.0.10', macAddress: 'a8:b1:d4:00:00:01', vendor: 'Cisco',
    suggestedType: null, suggestedName: 'Switch1', centralSerial: null, matchedVendor: 'cisco', centralMatch: null, openPorts: [22],
  });
  await discoveryService.importDevice('dd3', { type: 'switch' }, 'u1');
  expect(mockPrisma.device.create.mock.calls[0][0].data).toMatchObject({ vendor: 'cisco', platform: 'ios-xe' });
});

test('a cloud match is already a DeviceType; port heuristics are Aruba-only', () => {
  expect(discoveryService.suggestType({ openPorts: [] }, { deviceType: 'access_point' })).toBe('access_point');
  expect(discoveryService.suggestType({ matchedVendor: 'juniper', openPorts: [22, 443] }, null)).toBeNull();
  expect(discoveryService.suggestType({ matchedVendor: 'aruba', openPorts: [22, 443] }, null)).toBe('switch');
});

test('the cloud cross-check keeps each match\'s vendor, platform and provider', async () => {
  CloudProviderFactory.activeProviders.mockResolvedValue([{
    id: 'int-mist',
    providerType: 'juniper_mist',
    label: 'My Mist (juniper_mist)',
    integration: { name: 'My Mist' },
    listInventory: async () => [{
      serial: 'SN2', name: 'JNEX-01', type: 'switch', model: 'EX4000-12MP', status: 'offline',
      vendor: 'juniper', platform: 'junos', macAddress: '4c:4a:b4:00:40:80',
    }],
  }]);

  const { byMac } = await discoveryService.getCloudInventory();

  expect(byMac.get('4c:4a:b4:00:40:80')).toMatchObject({
    serial: 'SN2', deviceType: 'switch', vendor: 'juniper', platform: 'junos',
    provider: 'juniper_mist', integrationName: 'My Mist',
  });
});

test('importing a cloud-matched host keeps its vendor and platform', async () => {
  mockPrisma.discoveredDevice.findUnique.mockResolvedValue({
    id: 'dd1', scanId: 's1', status: 'new', ipAddress: '172.16.10.102', macAddress: '4c:4a:b4:00:40:80',
    suggestedType: 'switch', suggestedName: 'JNEX-01', centralSerial: 'SN2', matchedVendor: 'juniper',
    centralMatch: { model: 'EX4000-12MP', vendor: 'juniper', platform: 'junos' }, openPorts: [22],
  });

  const result = await discoveryService.importDevice('dd1', {}, 'u1');
  const data = mockPrisma.device.create.mock.calls[0][0].data;

  expect(result).toBeTruthy();
  expect(data).toMatchObject({ serial: 'SN2', vendor: 'juniper', platform: 'junos', model: 'EX4000-12MP' });
});

test('importing a host with no known serial stores none, not its MAC', async () => {
  mockPrisma.device.create.mockClear();
  mockPrisma.discoveredDevice.findUnique.mockResolvedValue({
    id: 'dd2', scanId: 's1', status: 'new', ipAddress: '172.16.1.1', macAddress: 'f4:03:43:00:50:e0',
    suggestedType: null, suggestedName: null, centralSerial: null, matchedVendor: null, centralMatch: null, openPorts: [22],
  });

  await discoveryService.importDevice('dd2', { name: 'Lab-Core', type: 'switch', platform: 'aos-s' }, 'u1');
  const data = mockPrisma.device.create.mock.calls[0][0].data;

  expect(data).toMatchObject({ serial: null, macAddress: 'f4:03:43:00:50:e0', platform: 'aos-s', model: 'Unknown' });
});

test('a routed host (no MAC) matches the cloud by IP, unless two cloud devices share that IP', async () => {
  CloudProviderFactory.activeProviders.mockResolvedValue([{
    id: 'c1', providerType: 'aruba_central', label: 'Aruba Central', integration: { name: 'Central' },
    listInventory: async () => [
      { serial: 'SG38', name: 'Sw-CoreA', type: 'switch', vendor: 'aruba', platform: 'aos-cx', macAddress: 'e4:de:40:00:80:80', ipAddress: '192.0.2.4' },
      // Offline in Central with a stale address that Sw-CoreA now uses.
      { serial: 'VN42', name: 'Sw-Agg', type: 'switch', vendor: 'aruba', platform: 'aos-cx', macAddress: 'ec:67:94:00:70:00', ipAddress: '192.0.2.4' },
      { serial: 'SG39', name: 'Sw-CoreB', type: 'switch', vendor: 'aruba', platform: 'aos-cx', macAddress: '14:ab:ec:00:10:00', ipAddress: '192.0.2.5' },
    ],
  }]);

  const { byMac, byIp } = await discoveryService.getCloudInventory();

  expect(byMac.size).toBe(3);
  expect(byIp.get('192.0.2.5')).toMatchObject({ serial: 'SG39', deviceName: 'Sw-CoreB' });
  expect(byIp.has('192.0.2.4')).toBe(false);
});

describe('how a scanned host relates to the inventory', () => {
  const { inventoryMatch } = require('../../src/services/discovery.service');
  const norm = discoveryService.normalizeMac.bind(discoveryService);
  const row = (over = {}) => ({ ipAddress: '10.0.0.5', macAddress: 'aa:bb:cc:00:00:01', existingDeviceId: 'd1', conflictType: 'mac_conflict', ...over });
  const dev = (over = {}) => ({ id: 'd1', name: 'Printer', type: 'endpoint', ipAddress: '10.0.0.5', macAddress: 'AA-BB-CC-00-00-01', ...over });

  test.each([
    ['same MAC and address: the device you have, not a conflict', row(), dev(), 'same'],
    ['same MAC, the inventory has another address', row(), dev({ ipAddress: '10.0.0.9' }), 'moved'],
    ['same IP, another MAC: something else holds the address', row({ conflictType: 'ip_conflict', macAddress: 'aa:bb:cc:00:00:02' }), dev(), 'address-taken'],
    ['same IP, no MAC to compare: the same device', row({ conflictType: 'ip_conflict', macAddress: null }), dev(), 'same'],
    ['cloud serial, same address', row({ conflictType: 'serial_conflict', macAddress: null }), dev({ type: 'switch' }), 'same'],
  ])('%s', (name, r, d, match) => {
    expect(inventoryMatch(r, d, norm)).toMatchObject({ id: 'd1', name: d.name, match });
  });

  test('a watched device says so; no match or a deleted device is null', () => {
    expect(inventoryMatch(row(), dev(), norm).watched).toBe(true);
    expect(inventoryMatch(row({ existingDeviceId: null }), null, norm)).toBeNull();
    expect(inventoryMatch(row(), undefined, norm)).toBeNull();
  });
});
