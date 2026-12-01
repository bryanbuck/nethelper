/**
 * Cisco Meraki provider against LIVE replies (tests/fixtures/meraki-live/):
 * one small organization read with scripts/probe-cloud.js, anonymised (names,
 * serials, MACs past the Meraki prefix, ids, addresses, times, port settings)
 * and reviewed before going public: two switches and three APs, one of them
 * long offline. No client data.
 *
 * meraki-provider.test.js pins the documented (spec) shapes; this file pins
 * what a real organization sent where the two differ: no productType on the
 * single-device record, "Port N" in the link layer, firmware status text.
 */
jest.mock('axios');

const axios = require('axios');
const MerakiProvider = require('../../src/services/cloud-providers/meraki.provider');

const live = (name) => require(`../fixtures/meraki-live/${name}.json`);
const BASE = 'https://api.meraki.com/api/v1';
const ORG = '/organizations/100001';
const SWITCH = live('device-switch'); // SN000002, Device 1
const AP = live('device-wireless'); // SN000001, the long-offline AP

const routes = {
  '/organizations': live('organizations'),
  [`${ORG}/inventory/devices`]: live('inventory-devices'),
  [`${ORG}/devices`]: live('devices'),
  [`${ORG}/devices/availabilities`]: live('devices-availabilities'),
  [`${ORG}/networks`]: live('networks'),
  [`${ORG}/switch/ports/topology/discovery/byDevice`]: live('switch-ports-discovery'),
  [`${ORG}/switch/ports/bySwitch`]: live('switch-ports-bySwitch'),
  '/networks/L_000002/topology/linkLayer': live('network-1-linkLayer'),
  // No alert had resolved in the capture window.
  [`${ORG}/assurance/alerts`]: (config) => (config.params?.resolved ? [] : live('alerts-active')),
  [`/devices/${SWITCH.serial}`]: SWITCH,
  [`/devices/${SWITCH.serial}/lldpCdp`]: live('device-switch-lldpCdp'),
  [`/devices/${AP.serial}`]: AP,
  [`/devices/${AP.serial}/lldpCdp`]: live('device-wireless-lldpCdp'),
};

const notFound = () => Object.assign(new Error('Request failed with status code 404'), {
  response: { status: 404, data: { errors: ['Not found'] }, headers: {} },
});

beforeAll(() => {
  MerakiProvider.minIntervalMs = 0;
  MerakiProvider.retryScale = 0;
});
beforeEach(() => {
  axios.mockReset();
  axios.mockImplementation(async (config) => {
    const path = config.url.replace(BASE, '');
    // Sections this capture doesn't hold answer 404, which a snapshot records as null.
    if (!(path in routes)) throw notFound();
    const reply = typeof routes[path] === 'function' ? routes[path](config) : routes[path];
    return { status: 200, data: reply, headers: {} };
  });
});

const make = () => new MerakiProvider({
  id: 'int-live', provider: 'cisco_meraki', name: 'Live', baseUrl: BASE, credentials: { apiKey: 'k', orgId: '100001' },
});

describe('Meraki live organization: inventory and status', () => {
  test('every claimed device, with its type, network, address and running version', async () => {
    const devices = await make().listInventory();
    const by = Object.fromEntries(devices.map((d) => [d.serial, d]));
    expect(devices).toHaveLength(5);
    expect(by.SN000002).toMatchObject({
      name: 'Device 1', model: 'MS220-8P', type: 'switch', status: 'online', ipAddress: '10.20.30.21',
      macAddress: '5c:5b:35:00:00:05', site: 'Network 1', firmwareVersion: 'MS 17.2.2',
      vendor: 'cisco', platform: 'meraki', cloudManaged: true,
    });
    expect(by.SN000004).toMatchObject({ model: 'MR44', type: 'access_point', status: 'online', firmwareVersion: 'MR 32.2.4' });
    // dormant (unreachable for two years) is offline; its `firmware` field says
    // "Not running configured version", which is not a version.
    expect(by.SN000001).toMatchObject({ model: 'MR36', status: 'offline', firmwareVersion: 'MR 32.2.4', metadata: { availability: 'dormant' } });
  });

  test('the status refresh agrees with the sync', async () => {
    const statuses = await make().listStatuses();
    expect(statuses.size).toBe(5);
    expect(statuses.get('SN000003')).toMatchObject({ status: 'online', ipAddress: '10.20.30.20', firmwareVersion: 'MS 17.2.2' });
    expect(statuses.get('SN000001')).toMatchObject({ status: 'offline', cloudConnectionStatus: 'not_reachable' });
  });
});

describe('Meraki live organization: settings snapshots', () => {
  test('the device record has no productType, and the model still decides the snapshot', async () => {
    expect(SWITCH).not.toHaveProperty('productType');
    expect(AP).not.toHaveProperty('productType');

    const sw = await make().getDeviceConfiguration(SWITCH.serial);
    const swSnapshot = JSON.parse(sw.text);
    expect(swSnapshot.device).toMatchObject({ serial: 'SN000002', model: 'MS220-8P' });
    // switch sections were asked, not wireless ones
    const asked = axios.mock.calls.map(([c]) => c.url.replace(BASE, ''));
    expect(asked.some((p) => p.startsWith(`/devices/${SWITCH.serial}/switch/`))).toBe(true);
    expect(asked.some((p) => p.includes('/wireless/'))).toBe(false);

    axios.mock.calls.length = 0;
    const ap = await make().getDeviceConfiguration(AP.serial);
    expect(JSON.parse(ap.text).device).toMatchObject({ serial: 'SN000001', model: 'MR36' });
    expect(axios.mock.calls.some(([c]) => c.url.includes(`/devices/${AP.serial}/wireless/`))).toBe(true);
  });

  test('a snapshot holds no state that changes between reads', async () => {
    const { text } = await make().getDeviceConfiguration(SWITCH.serial);
    for (const field of ['lanIp', 'firmware', 'configurationUpdatedAt', 'url']) {
      expect(JSON.parse(text).device).not.toHaveProperty(field);
    }
  });
});

describe('Meraki live organization: topology', () => {
  test('each link once, with port names both reads agree on', async () => {
    const neighbors = await make().listNeighbors();
    const links = (serial) => neighbors.get(serial).neighbors.map((n) => [n.localPort, n.mac, n.portId]);

    // Device 1: port 2 to the other switch, ports 3 and 4 to the two MR44s
    expect(links('SN000002')).toEqual([
      ['2', '5c:5b:35:00:00:02', '1'],
      ['3', '5c:5b:35:00:00:03', '0'],
      ['4', '5c:5b:35:00:00:04', '0'],
    ]);
    expect(links('SN000003')).toEqual([['1', '5c:5b:35:00:00:05', '2']]);
    // The APs' links come from the link layer, which says "Port 0" / "Port 4"
    expect(links('SN000004')).toEqual([['0', '5c:5b:35:00:00:05', '4']]);
    expect(links('SN000005')).toEqual([['0', '5c:5b:35:00:00:05', '3']]);
    expect(neighbors.get('SN000002').neighbors.every((n) => n.protocol === 'lldp')).toBe(true);
    expect(neighbors.get('SN000002').identity).toEqual({ chassisId: '5c:5b:35:00:00:05', sysName: 'Device 1' });
  });

  test('switch VLANs come from the port config; the dormant AP is offline with no links', async () => {
    const neighbors = await make().listNeighbors();
    expect(Object.keys(neighbors.get('SN000002').vlans.ports)).toHaveLength(10);
    expect(neighbors.get('SN000001')).toMatchObject({ online: false, neighbors: [], vlans: null });
  });
});

describe('Meraki live organization: alerts', () => {
  test('a network-level alert is mirrored; the device-unreachable one is NetHelper\'s own offline', async () => {
    const { alarms, activeIds } = await make().listAlarms({ since: new Date('2026-11-01T00:00:00Z') });
    expect(live('alerts-active')).toHaveLength(2);
    expect(activeIds).toEqual(['900000000000001']);
    expect(alarms).toEqual([expect.objectContaining({
      externalId: '900000000000001',
      type: 'insecure_sm_networks_disabled_enrollment_auth_alert',
      name: 'Endpoint management - Enrollment Auth Disabled',
      severity: 'warning',
      status: 'active',
      siteName: 'Network 2',
      serials: [],
    })]);
  });
});

describe('firmwareOf', () => {
  const { firmwareOf } = MerakiProvider;
  test('prefers the running version, never a status text', () => {
    expect(firmwareOf({ firmware: 'switch-17-2-2', details: [{ name: 'Running software version', value: 'MS 17.2.2' }] })).toBe('MS 17.2.2');
    expect(firmwareOf({ firmware: 'wireless-25-14' })).toBe('wireless-25-14');
    expect(firmwareOf({ firmware: 'Not running configured version' })).toBeNull();
    expect(firmwareOf({ firmware: 'Not running configured version', details: [{ name: 'Running software version', value: 'MR 32.2.4' }] }))
      .toBe('MR 32.2.4');
    expect(firmwareOf(null)).toBeNull();
  });
});
