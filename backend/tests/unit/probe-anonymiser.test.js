/**
 * scripts/probe-cloud.js Anonymiser: what a tester's .anon.json captures
 * must not carry. Meraki first (network ids, serials and the org id inside
 * paths, client user names).
 */
jest.mock('../../src/config/database', () => ({ connectDatabase: jest.fn(), disconnectDatabase: jest.fn(), getPrisma: jest.fn() }));
jest.mock('../../src/config/redis', () => ({ connectRedis: jest.fn(), disconnectRedis: jest.fn() }));

const { Anonymiser, merakiNames, merakiPlan } = require('../../scripts/probe-cloud');

describe('probe Anonymiser', () => {
  test('Meraki network ids, serials and the org id are replaced in values and inside paths, consistently', () => {
    const a = new Anonymiser();
    a.addEmbedded('2930418', '100001');
    const reply = [
      { id: 'L_646829496481105433', organizationId: '2930418', name: 'Main Office' },
      { serial: 'Q2HP-ABCD-1234', networkId: 'L_646829496481105433', url: 'https://n123.meraki.com/o/x/manage' },
    ];
    a.learn(reply);
    const out = a.walk(reply);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/646829496481105433|Q2HP-ABCD-1234|2930418/);
    expect(out[0].id).toBe(out[1].networkId); // the link between replies survives
    expect(out[0].organizationId).toBe('100001');

    const path = a.text('/organizations/2930418/networks/L_646829496481105433/clients');
    expect(path).toBe(`/organizations/100001/networks/${out[0].id}/clients`);
    expect(a.text('device-Q2HP-ABCD-1234-settings')).toBe(`device-${out[1].serial}-settings`);
  });

  test('firmware upgrade replies lose network and device names, serials and MACs', () => {
    const a = new Anonymiser();
    a.addLiteral('Main Office', 'Network 1');
    a.addLiteral('Core Switch', 'Device 1');
    const reply = [
      {
        upgradeId: '1234', status: 'Completed', productTypes: 'switch',
        network: { id: 'L_646829496481105433', name: 'Main Office' },
        toVersion: { id: 2001, shortName: 'MS 17.1.3', firmware: 'switch-17-1-3' },
      },
      { serial: 'Q2HP-ABCD-1234', mac: 'e0:55:3d:12:34:56', name: 'Core Switch', upgrade: { status: 'Completed' } },
    ];
    a.learn(reply);
    const out = a.walk(reply);
    expect(JSON.stringify(out)).not.toMatch(/646829496481105433|Main Office|Core Switch|Q2HP-ABCD-1234|e0:55:3d:12:34:56/);
    expect(out[0].toVersion.firmware).toBe('switch-17-1-3'); // public version strings stay
    expect(out[0].network.name).toBe('Network 1');
  });

  test('client user names are replaced whatever the vendor calls the key', () => {
    const a = new Anonymiser();
    const out = a.walk([{ user: 'jdoe@corp.example' }, { userName: 'jdoe@corp.example' }, { username: ['asmith'] }]);
    expect(out[0].user).toBe(out[1].userName);
    expect(JSON.stringify(out)).not.toMatch(/jdoe|asmith/);
  });
  test('Meraki names inside LLDP text, typed port names and numeric ids are replaced (live leaks, 2026-12-01)', () => {
    const captured = [
      { file: 'org', data: { id: '646829496481105433', name: 'Acme Home Net', management: { details: [{ name: 'customer number', value: '01234567' }] } } },
      { file: 'network-1-groupPolicies', data: [{ groupPolicyId: '100', name: 'jsmith' }] },
      { file: 'inventory-devices', data: [{ serial: 'Q2HP-ABCD-1234', orderNumber: '4S1234567' }] },
      { file: 'network-1-applianceSettings', data: { dynamicDns: { enabled: true, prefix: 'home-fw-mx' }, subnet: { prefix: '10.0.0.0/24' } } },
      { file: 'network-1-clients', data: [{ ip6: 'fd00:1111:2222:3333::5', ip6Local: 'fe80::1' }] },
      { file: 'device-switch-managementInterface', data: { wan1: { staticSubnetMask: '255.255.255.0', staticDns: ['8.8.8.8'] } } },
      { file: 'devices', data: [
        { serial: 'Q2HP-ABCD-1234', name: 'esw-hall', mac: 'e0:55:3d:12:34:56' },
        { serial: 'Q3AL-ABCD-5678', name: 'ap-lobby', mac: 'f8:9e:28:12:34:56' },
      ] },
      { file: 'switch-ports-bySwitch', data: { items: [{ serial: 'Q2HP-ABCD-1234', ports: [{ portId: '1', name: 'Uplink to gi1/0/2.core-sw1' }] }] } },
      { file: 'switch-ports-discovery', data: { items: [{ serial: 'Q2HP-ABCD-1234', ports: [{ portId: '3', lldp: [
        { name: 'System name', value: 'Meraki MR44 - ap-lobby' },
        { name: 'Port description', value: 'Uplink to gi1/0/2.core-sw1' },
      ] }] }] } },
      { file: 'alerts-active', data: [{ id: '646829496111111111', cursor: '646829496111111111', scope: { devices: [{ nodeId: 123456789012345 }] } }] },
      { file: 'network-1-linkLayer', data: { nodes: [{ derivedId: '123456789012345' }, { derivedId: 'unknown-123456789012345-1' }, { derivedId: '1234567' }] } },
    ];
    const a = new Anonymiser();
    merakiNames(a, captured);
    for (const { data } of captured) a.learn(data);
    const out = Object.fromEntries(captured.map(({ file, data }) => [file, a.walk(data)]));
    const text = JSON.stringify(out);

    expect(text).not.toMatch(/ap-lobby|esw-hall|core-sw1|646829496|123456789012345|1234567|Acme|01234567|jsmith|4S1234567|home-fw-mx|fd00:1111/);
    expect(out['network-1-applianceSettings'].subnet.prefix).toBe('10.0.0.0/24');
    expect(out['device-switch-managementInterface'].wan1.staticSubnetMask).toBe('255.255.255.0');
    expect(out['device-switch-managementInterface'].wan1.staticDns).toEqual(['203.0.113.1']);
    const tlvs = out['switch-ports-discovery'].items[0].ports[0].lldp;
    expect(tlvs[0]).toEqual({ name: 'System name', value: 'Meraki MR44 - Device 2' }); // TLV names stay
    expect(tlvs[1].value).toBe(out['switch-ports-bySwitch'].items[0].ports[0].name);
    // one id, one replacement, whatever its form
    const alert = out['alerts-active'][0];
    expect(alert.id).toBe(alert.cursor);
    expect(String(alert.scope.devices[0].nodeId)).toBe(out['network-1-linkLayer'].nodes[0].derivedId);
    expect(out['network-1-linkLayer'].nodes[1].derivedId).toBe(`unknown-${out['network-1-linkLayer'].nodes[0].derivedId}-1`);
  });

  test('LLDP/CDP names of neighbors that aren\'t the org\'s own devices are replaced (2026-12-09)', () => {
    const captured = [
      { file: 'devices', data: [{ serial: 'Q2HP-ABCD-1234', name: 'esw-hall' }] },
      { file: 'switch-1-ports-statuses', data: [
        { portId: '7', lldp: { systemName: 'acme-core-sw01', systemDescription: 'Aruba JL660A' } },
        { portId: '2', lldp: { systemName: 'Meraki MS220-8P - esw-hall' }, cdp: { deviceId: '0c8ddb000001' } },
      ] },
      { file: 'switch-ports-discovery', data: { items: [{ ports: [{ portId: '8', lldp: [{ name: 'System name', value: 'acme-core-sw01' }], cdp: [{ name: 'Device ID', value: 'acme-router' }] }] }] } },
    ];
    const a = new Anonymiser();
    merakiNames(a, captured);
    for (const { data } of captured) a.learn(data);
    const out = Object.fromEntries(captured.map(({ file, data }) => [file, a.walk(data)]));
    expect(JSON.stringify(out)).not.toMatch(/acme|esw-hall/);
    const statuses = out['switch-1-ports-statuses'];
    expect(statuses[0].lldp.systemName).toBe(out['switch-ports-discovery'].items[0].ports[0].lldp[0].value); // one name, one replacement
    expect(statuses[0].lldp.systemDescription).toBe('Aruba JL660A'); // a model isn't a name
    expect(statuses[1].lldp.systemName).toBe('Meraki MS220-8P - Device 1');
  });

  test('the switch event log loses client descriptions', () => {
    const captured = [
      { file: 'network-1-events-switch', data: { events: [{ type: 'port_status', clientDescription: 'kitchen-printer', deviceName: 'esw-hall' }] } },
      { file: 'devices', data: [{ serial: 'Q2HP-ABCD-1234', name: 'esw-hall' }] },
    ];
    const a = new Anonymiser();
    merakiNames(a, captured);
    for (const { data } of captured) a.learn(data);
    const text = JSON.stringify(captured.map(({ data }) => a.walk(data)));
    expect(text).not.toMatch(/kitchen-printer|esw-hall/);
  });
});

describe('probe merakiPlan', () => {
  test('reads each switch\'s port statuses, org device statuses, the switch event log, 14 days of resolved alerts and the redirect check', async () => {
    const calls = [];
    const probe = jest.fn(async (name, endpoint, params = {}, options = {}) => {
      calls.push({ name, endpoint, params, getter: Boolean(options.getter) });
      if (name === 'networks') return [{ id: 'L_1', productTypes: ['switch', 'wireless'] }];
      if (name === 'devices') {
        return [
          { serial: 'Q2HP-AAAA-0001', productType: 'switch' },
          { serial: 'Q2HP-AAAA-0002', productType: 'switch' },
          { serial: 'Q3AL-AAAA-0003', productType: 'wireless' },
        ];
      }
      return null;
    });
    const provider = { orgPath: '/organizations/1', orgId: '1', baseUrl: 'https://api.meraki.com/api/v1', integration: { credentials: {} } };
    await merakiPlan(provider, probe, new Anonymiser());
    const byName = Object.fromEntries(calls.map((c) => [c.name, c]));

    expect(byName['switch-1-ports-statuses'].endpoint).toBe('/devices/Q2HP-AAAA-0001/switch/ports/statuses');
    expect(byName['switch-2-ports-statuses'].endpoint).toBe('/devices/Q2HP-AAAA-0002/switch/ports/statuses');
    expect(byName['switch-3-ports-statuses']).toBeUndefined();
    expect(byName['devices-statuses'].endpoint).toBe('/organizations/1/devices/statuses');
    expect(byName['network-1-events-switch']).toMatchObject({ endpoint: '/networks/L_1/events', params: { productType: 'switch' } });
    expect(byName['network-1-eventTypes'].endpoint).toBe('/networks/L_1/events/eventTypes');
    const days = (Date.now() - Date.parse(byName['alerts-resolved'].params.tsStart)) / 86400000;
    expect(Math.round(days)).toBe(14);
    // the redirect check is its own GET, run through the probe's recorder
    expect(byName['redirect-check']).toMatchObject({ endpoint: '/organizations', getter: true });
  });
});
