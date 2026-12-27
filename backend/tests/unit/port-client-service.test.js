/**
 * Port Identity collector (services/ports/port-client.service.js): one run
 * over live-captured tables, with Prisma, the CX session and the cloud
 * provider mocked.
 */
const swStudioMacs = require('../fixtures/aos-cx-live/port-clients/sw-studio-macs.json');
const swStudioArp = require('../fixtures/aos-cx-live/port-clients/sw-studio-arp.json');
const swStudioIfaces = require('../fixtures/aos-cx-live/port-clients/sw-studio-interfaces.json');
const centralClients = require('../fixtures/central-live/clients.json');
const { Prisma } = require('@prisma/client');
const fs = require('fs');
const path = require('path');

const fixture = (dir, name) => fs.readFileSync(path.join(__dirname, '../fixtures', dir, 'port-clients', name), 'utf8');
const aosS = (name) => fixture('aos-s-live', name);
const junos = (name) => fixture('junos-live', name);
const AOS_S_TABLES = {
  macs: aosS('show-mac-address.txt'),
  arp: aosS('show-arp.txt'),
  status: aosS('show-interfaces-status.txt'),
  names: aosS('show-name.txt'),
  trunks: aosS('show-trunks.txt'),
  poe: aosS('show-power-over-ethernet-brief.txt'),
  dhcp: aosS('show-dhcp-snooping-binding.txt'),
};
const JUNOS_TABLES = {
  macs: junos('ethernet-switching-table.xml'),
  arp: junos('arp-table.xml'),
  interfaces: junos('interfaces-terse.xml'),
  descriptions: junos('interfaces-descriptions.xml'),
  poe: junos('poe-interface.xml'),
  dhcp: junos('dhcp-security-binding.xml'),
  errors: {},
};

const serialOf = (name) => centralClients.items.find((i) => i.connectedTo === name).connectedDeviceSerial;

const mockPrisma = {
  device: { findMany: jest.fn() },
  deviceLink: { findMany: jest.fn(async () => []) },
  portNote: { findMany: jest.fn(async () => []) },
  portClient: {
    findMany: jest.fn(async () => []), update: jest.fn(async () => ({})), updateMany: jest.fn(), createMany: jest.fn(),
  },
  portReadState: {
    upsert: jest.fn(async () => ({})),
    deleteMany: jest.fn(async () => ({ count: 0 })),
    updateMany: jest.fn(async () => ({ count: 0 })),
    findUnique: jest.fn(async () => null),
  },
  cloudAlarm: { findMany: jest.fn(async () => []) },
  $executeRaw: jest.fn(async () => 0),
};
mockPrisma.$transaction = jest.fn(async (fn) => fn(mockPrisma));

const mockCx = { getClientTables: jest.fn() };
const mockSsh = { getClientTables: jest.fn() };
const mockJunos = { getClientTables: jest.fn() };
const mockProvider = {
  integration: { id: 'int-central' },
  label: 'Aruba Central',
  supports: (c) => c === 'wired-clients',
  listWiredClients: jest.fn(),
};

jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/settings.service', () => ({
  getDeviceCredentialsForUse: jest.fn(async (id) => (id === 'no-cred' ? null : { username: 'u', password: 'p' })),
}));
jest.mock('../../src/services/device-poller.service', () => ({
  withCxSession: jest.fn(async (device, creds, fn) => fn(mockCx)),
}));
jest.mock('../../src/services/ssh-device.service', () => mockSsh);
jest.mock('../../src/services/device-api/junos-api', () => jest.fn(() => mockJunos));
jest.mock('../../src/services/cloud-providers/cloud-provider-factory', () => ({
  forDevice: jest.fn(async () => mockProvider),
}));
jest.mock('../../src/services/discovery.service', () => ({ lookupVendor: () => null }));
const mockQueue = { getWaiting: jest.fn(async () => []), add: jest.fn(async () => ({ id: 'j1' })) };
jest.mock('../../src/config/bull', () => ({ getQueue: () => mockQueue }));
const mockAlerts = { raise: jest.fn(async () => null), clearPortsExcept: jest.fn(async () => 0) };
jest.mock('../../src/services/alert.service', () => mockAlerts);
const mockExpected = { reconcile: jest.fn(async () => ({ missing: 0 })) };
jest.mock('../../src/services/ports/expected-alerts', () => mockExpected);

const { parseCentralWiredClients } = require('../../src/services/ports/parsers/cloud-clients');
const devicePoller = require('../../src/services/device-poller.service');
const deviceEvents = require('../../src/services/device-events.service');
const service = require('../../src/services/ports/port-client.service');

const studio = {
  id: 'd-studio', name: 'Sw-Studio', type: 'switch', vendor: 'aruba', platform: 'aos-cx', model: 'CX-6200F',
  managementMode: 'cloud', ipAddress: '10.0.0.2', serial: serialOf('Sw-Studio'), macAddress: null,
};
const mgmt = {
  id: 'no-cred', name: 'Sw-Mgmt', type: 'switch', vendor: 'aruba', platform: 'aos-s', model: 'AS-2930F',
  managementMode: 'cloud', ipAddress: '10.0.0.3', serial: serialOf('Sw-Mgmt'), macAddress: null,
};
const directAosS = {
  id: 'd-aoss', name: 'Lab-2930', type: 'switch', vendor: 'aruba', platform: 'aos-s', managementMode: 'direct', ipAddress: '10.0.0.4',
};
const directJunos = {
  id: 'd-ex', name: 'EX-1', type: 'switch', vendor: 'juniper', platform: 'junos', managementMode: 'direct', ipAddress: '10.0.0.5',
};
// A platform with no client source at all.
const noReader = {
  id: 'd-mx', name: 'MX-1', type: 'switch', vendor: 'cisco', platform: 'meraki', managementMode: 'direct', ipAddress: '10.0.0.6',
};

function setDevices(switches) {
  mockPrisma.device.findMany.mockImplementation(async ({ where }) => (where.type === 'switch' ? switches : []));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCx.getClientTables.mockResolvedValue({ interfaces: swStudioIfaces, macs: swStudioMacs, arp: swStudioArp });
  mockProvider.listWiredClients.mockImplementation(async () => parseCentralWiredClients(centralClients.items, new Date()));
  mockSsh.getClientTables.mockResolvedValue(AOS_S_TABLES);
  mockJunos.getClientTables.mockResolvedValue(JUNOS_TABLES);
});

describe('collectAll', () => {
  it('reads AOS-CX over REST, a Central-only switch from the cloud, and skips what has no source', async () => {
    setDevices([studio, mgmt, noReader]);
    const summary = await service.collectAll({ trigger: 'manual' });

    expect(summary).toMatchObject({ total: 3, ok: 2, skipped: 1, failed: 0 });
    expect(summary.results.find((r) => r.name === 'MX-1')).toMatchObject({ status: 'unsupported' });
    // A Central-managed AOS-S switch is never read over SSH.
    expect(mockSsh.getClientTables).not.toHaveBeenCalled();
    // One cloud read for the run, shared by both cloud-managed switches.
    expect(mockProvider.listWiredClients).toHaveBeenCalledTimes(1);

    const created = mockPrisma.portClient.createMany.mock.calls.map(([a]) => a.data);
    const studioRows = created.find((rows) => rows[0].deviceId === 'd-studio');
    // The 56-MAC uplink keeps a count; the phone, the PC behind it and one more client are stored.
    expect(studioRows.map((r) => r.port).sort()).toEqual(['1/1/1', '1/1/4', '1/1/4']);
    expect(studioRows.every((r) => r.state === 'present' && r.sources.includes('mac-table'))).toBe(true);
    // Nullable JSON columns are written as SQL NULL, never JSON null.
    expect(created.flat().some((r) => r.lldp === null || r.profile === null || r.goneDetail === null)).toBe(false);
    expect(studioRows.filter((r) => r.lldp === Prisma.DbNull).length).toBeGreaterThan(0);

    const mgmtRows = created.find((rows) => rows[0].deviceId === 'no-cred');
    const connected = centralClients.items.filter((i) => i.connectedTo === 'Sw-Mgmt' && i.type === 'Wired' && i.status === 'Connected');
    expect(mgmtRows).toHaveLength(connected.length);
    expect(mgmtRows.every((r) => r.sources.includes('cloud-wired') && r.profile?.source === 'Aruba Central')).toBe(true);

    const states = mockPrisma.portReadState.upsert.mock.calls.map(([a]) => a.create);
    expect(states).toEqual(expect.arrayContaining([
      expect.objectContaining({ deviceId: 'd-studio', source: 'device-rest', error: null }),
      expect.objectContaining({ deviceId: 'no-cred', source: 'cloud', error: null }),
    ]));
    expect(states.find((s) => s.deviceId === 'd-studio').portSummary['1/1/13']).toMatchObject({ uplink: true, macCount: 56 });
    // Pinned devices are checked once, after moves, on the switches read this time.
    expect(mockExpected.reconcile).toHaveBeenCalledTimes(1);
    expect(mockExpected.reconcile.mock.calls[0][0].sort()).toEqual(['d-studio', 'no-cred']);
  });

  it('a failed switch read with no cloud records the failure and changes no sighting', async () => {
    const direct = { ...studio, id: 'd-direct', managementMode: 'direct' };
    setDevices([direct]);
    devicePoller.withCxSession.mockRejectedValueOnce(new Error('connect ETIMEDOUT'));
    const summary = await service.collectAll();

    expect(summary).toMatchObject({ ok: 0, failed: 1 });
    expect(mockPrisma.portClient.createMany).not.toHaveBeenCalled();
    expect(mockPrisma.portClient.update).not.toHaveBeenCalled();
    expect(mockPrisma.portReadState.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ deviceId: 'd-direct', source: 'device-rest', error: expect.stringContaining('ETIMEDOUT') }),
      update: expect.not.objectContaining({ lastSuccessAt: expect.anything() }),
    }));
  });

  it('a failed switch read falls back to the cloud and says the device read failed', async () => {
    setDevices([studio]);
    devicePoller.withCxSession.mockRejectedValueOnce(new Error('401 Unauthorized'));
    const summary = await service.collectAll();

    expect(summary.results[0]).toMatchObject({ status: 'ok', source: 'Aruba Central' });
    const sources = mockPrisma.portReadState.upsert.mock.calls.map(([a]) => [a.create.source, a.create.error]);
    expect(sources).toEqual(expect.arrayContaining([['cloud', null], ['device-rest', '401 Unauthorized']]));
  });

  it('ends a sighting on another port when the MAC is now present on exactly one edge port', async () => {
    setDevices([{ ...studio, managementMode: 'direct' }]);
    const phoneMac = Object.values(swStudioMacs['18']).find((e) => e.port['1/1/4']).mac_addr.toLowerCase();
    mockPrisma.portClient.findMany.mockImplementation(async ({ where }) => (where.mac
      ? [{ id: 'old', deviceId: 'd-other', port: '1/1/9', mac: phoneMac, state: 'present' }]
      : []));
    const summary = await service.collectAll();

    expect(summary.moved).toBe(1);
    expect(mockPrisma.portClient.update).toHaveBeenCalledWith({
      where: { id: 'old' },
      data: expect.objectContaining({ state: 'gone', goneReason: 'moved', goneDetail: { deviceId: 'd-studio', port: '1/1/4' } }),
    });
  });
});

describe('spanning tree per port', () => {
  const direct = { ...studio, id: 'd-cx', managementMode: 'direct' };
  // Invented: Root Guard holds 1/1/2, 1/1/3 is a healthy backup path.
  const STP = {
    'mstp,0': {
      '1/1/2': { port_state: 'Blocking', port_role: 'Alternate', port_inconsistent: { root_guard: true } },
      '1/1/3': { port_state: 'Blocking', port_role: 'Alternate', port_inconsistent: {} },
      '1/1/5': { port_state: 'Blocking', port_role: 'Disabled', port_inconsistent: {} },
    },
  };
  const stored = () => mockPrisma.portReadState.upsert.mock.calls.map(([a]) => a.create).find((c) => c.deviceId === direct.id);

  it('puts the switch\'s STP on its ports and alerts only on the guard-held one', async () => {
    setDevices([direct]);
    mockCx.getClientTables.mockResolvedValueOnce({
      interfaces: swStudioIfaces, macs: swStudioMacs, arp: swStudioArp, stp: STP,
    });
    await service.collectAll();

    const summary = stored().portSummary;
    expect(summary['1/1/2'].stp).toMatchObject({ state: 'blocking', inconsistent: ['Root Guard'] });
    expect(summary['1/1/3'].stp).toMatchObject({ state: 'blocking', role: 'Alternate', inconsistent: [] });
    expect(summary['1/1/5'].stp).toBeUndefined();
    // STP was read: the map can tell "nothing blocked" from "not read".
    expect(stored().stpReadAt).toBeInstanceOf(Date);
    expect(mockAlerts.raise).toHaveBeenCalledTimes(1);
    expect(mockAlerts.raise).toHaveBeenCalledWith('port.stp-inconsistent', expect.objectContaining({
      subjectKey: 'd-cx', deviceId: 'd-cx', port: '1/1/2', title: expect.stringContaining('Root Guard'),
    }), { bump: false });
    expect(mockAlerts.clearPortsExcept).toHaveBeenCalledWith('port.stp-inconsistent', 'd-cx', ['1/1/2']);
  });

  it('a failed STP read keeps the stored state, says so, and leaves the alerts alone', async () => {
    setDevices([direct]);
    mockPrisma.portReadState.findUnique.mockResolvedValueOnce({
      portSummary: { '1/1/2': { label: '1/1/2', macCount: 0, stp: { state: 'blocking', role: 'Alternate', inconsistent: ['Root Guard'], instances: [] } } },
    });
    mockCx.getClientTables.mockResolvedValueOnce({
      interfaces: swStudioIfaces, macs: swStudioMacs, arp: swStudioArp, stp: {}, stpError: '500 Internal Server Error',
    });
    await service.collectAll();

    const call = mockPrisma.portReadState.upsert.mock.calls.find(([a]) => a.create.deviceId === direct.id)[0];
    expect(call.create.portSummary['1/1/2'].stp.inconsistent).toEqual(['Root Guard']);
    expect(call.update.error).toContain('Spanning tree: 500');
    // Not read this time: the last STP read time stays as it was.
    expect(call.update.stpReadAt).toBeUndefined();
    expect(mockAlerts.raise).not.toHaveBeenCalled();
    expect(mockAlerts.clearPortsExcept).not.toHaveBeenCalled();
  });

  it('a cloud\'s STP fills a switch read only from the cloud, with an entry for a port that had no client', async () => {
    setDevices([mgmt]);
    const ports = new Map([['49', { state: 'blocking', role: 'Alternate', inconsistent: ['Loop Guard'], instances: [] }]]);
    const provider = {
      ...mockProvider,
      supports: (c) => c === 'wired-clients' || c === 'port-stp',
      listPortStp: jest.fn(async () => new Map([[mgmt.serial, { ports, readAt: new Date() }]])),
    };
    const factory = require('../../src/services/cloud-providers/cloud-provider-factory');
    factory.forDevice.mockResolvedValue(provider);
    try {
      await service.collectAll();
    } finally {
      factory.forDevice.mockResolvedValue(mockProvider);
    }
    const summary = mockPrisma.portReadState.upsert.mock.calls.map(([a]) => a.create).find((c) => c.deviceId === 'no-cred').portSummary;
    expect(summary['49']).toMatchObject({ macCount: 0, stp: { inconsistent: ['Loop Guard'] } });
    expect(provider.listPortStp).toHaveBeenCalledTimes(1);
    expect(mockAlerts.raise).toHaveBeenCalledWith('port.stp-inconsistent', expect.objectContaining({ port: '49' }), { bump: false });
  });

  it('a cloud that keys STP by switch MAC (Mist) is matched by the device\'s MAC', async () => {
    const mistSwitch = { ...mgmt, macAddress: '02-00-5E-00-00-09' };
    setDevices([mistSwitch]);
    const ports = new Map([['ge-0/0/6', { state: 'blocking', role: 'Disabled', inconsistent: ['BPDU Guard'], instances: [] }]]);
    const provider = {
      ...mockProvider,
      supports: (c) => c === 'wired-clients' || c === 'port-stp',
      listPortStp: jest.fn(async () => new Map([['02:00:5e:00:00:09', { ports, readAt: new Date() }]])),
    };
    const factory = require('../../src/services/cloud-providers/cloud-provider-factory');
    factory.forDevice.mockResolvedValue(provider);
    try {
      await service.collectAll();
    } finally {
      factory.forDevice.mockResolvedValue(mockProvider);
    }
    const summary = mockPrisma.portReadState.upsert.mock.calls.map(([a]) => a.create).find((c) => c.deviceId === 'no-cred').portSummary;
    expect(summary['ge-0/0/6'].stp.inconsistent).toEqual(['BPDU Guard']);
  });

  it('a port an active cloud STP alarm names is left to that alarm', async () => {
    setDevices([direct]);
    mockCx.getClientTables.mockResolvedValueOnce({
      interfaces: swStudioIfaces, macs: swStudioMacs, arp: swStudioArp, stp: STP,
    });
    mockPrisma.cloudAlarm.findMany.mockResolvedValueOnce([
      { name: 'Inconsistent STP Port', type: 'Inconsistent STP Port', summary: 'Switch Sw-Lab port 1/1/2 is blocked by STP due to inconsistent state, reason: Root Guard.', data: null },
    ]);
    await service.collectAll();

    expect(mockAlerts.raise).not.toHaveBeenCalled();
    expect(mockAlerts.clearPortsExcept).toHaveBeenCalledWith('port.stp-inconsistent', 'd-cx', []);
  });
});

describe('applyStp', () => {
  const { applyStp } = service;
  const held = { state: 'blocking', role: 'Root', inconsistent: [], instances: [] };

  it('the switch\'s own read beats the cloud\'s', () => {
    const summary = {};
    const out = applyStp(summary, {
      read: { direct: { stp: new Map([['1/1/1', held]]) }, cloudStp: new Map([['1/1/9', held]]) },
    });
    expect([...out.keys()]).toEqual(['1/1/1']);
    expect(Object.keys(summary)).toEqual(['1/1/1']);
  });

  it('a switch read without STP (no reader yet) takes the cloud\'s', () => {
    const summary = {};
    applyStp(summary, { read: { direct: { stp: undefined }, cloudStp: new Map([['ge-0/0/1', held]]) } });
    expect(summary['ge-0/0/1'].stp).toBe(held);
  });

  it('no read at all keeps the previous state and returns null', () => {
    const summary = { '1/1/1': { label: '1/1/1', macCount: 2 } };
    const out = applyStp(summary, { read: { direct: { stp: null } }, previous: { '1/1/1': { stp: held }, '1/1/7': { label: 'p7' } } });
    expect(out).toBeNull();
    expect(summary['1/1/1']).toMatchObject({ macCount: 2, stp: held });
    expect(summary['1/1/7']).toBeUndefined();
  });
});

describe('direct reads of AOS-S and Junos', () => {
  const rowsOf = (id) => mockPrisma.portClient.createMany.mock.calls.map(([a]) => a.data).find((rows) => rows[0].deviceId === id);
  const stateOf = (id) => mockPrisma.portReadState.upsert.mock.calls.map(([a]) => a.create).find((c) => c.deviceId === id);

  it('reads a direct AOS-S switch over SSH: clients, IPs from its ARP, every port listed', async () => {
    setDevices([directAosS]);
    const summary = await service.collectAll();

    expect(summary.results[0]).toMatchObject({ status: 'ok', source: 'SSH', clients: 12 });
    expect(mockSsh.getClientTables).toHaveBeenCalledTimes(1);
    const rows = rowsOf('d-aoss');
    expect(rows.filter((r) => r.port === '7')).toHaveLength(4);
    expect(rows.find((r) => r.port === '3')).toMatchObject({ vlan: 101, ip: '10.20.1.25', state: 'present' });
    expect(rows.find((r) => r.port === '3').sources).toEqual(['arp', 'mac-table']);
    const state = stateOf('d-aoss');
    expect(state).toMatchObject({ source: 'ssh', error: null });
    expect(state.portSummary['6']).toMatchObject({ macCount: 0, linkUp: false, label: '6' });
    expect(state.portSummary['7']).toMatchObject({ macCount: 4, linkUp: true });
  });

  it('a switch that refuses the MAC table command is a failed read under ssh', async () => {
    setDevices([directAosS]);
    mockSsh.getClientTables.mockResolvedValueOnce({ ...AOS_S_TABLES, macs: 'Invalid input: mac-address' });
    const summary = await service.collectAll();

    expect(summary).toMatchObject({ ok: 0, failed: 1 });
    expect(mockPrisma.portClient.createMany).not.toHaveBeenCalled();
    expect(mockPrisma.portReadState.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ deviceId: 'd-aoss', source: 'ssh', error: expect.stringContaining('MAC address table') }),
    }));
  });

  it('reads Junos over NETCONF and leaves SSH alone', async () => {
    setDevices([directJunos]);
    const summary = await service.collectAll();

    expect(summary.results[0]).toMatchObject({ status: 'ok', source: 'Junos NETCONF', clients: 1 });
    expect(mockSsh.getClientTables).not.toHaveBeenCalled();
    expect(rowsOf('d-ex')[0]).toMatchObject({ port: 'ge-0/0/11', vlan: 1, ip: '10.20.10.1' });
    expect(stateOf('d-ex')).toMatchObject({ source: 'device-rest' });
    expect(Object.keys(stateOf('d-ex').portSummary)).toHaveLength(12);
  });

  it('falls back to the SSH CLI only when NETCONF is off', async () => {
    setDevices([directJunos]);
    mockJunos.getClientTables.mockRejectedValueOnce(Object.assign(new Error('subsystem refused'), { code: 'NETCONF_UNAVAILABLE' }));
    mockSsh.getClientTables.mockResolvedValueOnce({
      macs: junos('cli-ethernet-switching-table.xml'), arp: junos('cli-arp-table.xml'), interfaces: junos('cli-interfaces-terse.xml'),
    });
    const summary = await service.collectAll();

    expect(summary.results[0]).toMatchObject({ status: 'ok', source: 'SSH', clients: 1 });
    expect(stateOf('d-ex')).toMatchObject({ source: 'ssh', error: null });
    // NETCONF being off is a note, not a failure filed under device-rest.
    expect(mockPrisma.portReadState.upsert).toHaveBeenCalledTimes(1);
  });

  it('does not retry an unreachable Junos switch over SSH', async () => {
    setDevices([directJunos]);
    mockJunos.getClientTables.mockRejectedValueOnce(new Error('connect ETIMEDOUT'));
    const summary = await service.collectAll();

    expect(summary).toMatchObject({ ok: 0, failed: 1 });
    expect(mockSsh.getClientTables).not.toHaveBeenCalled();
    expect(mockPrisma.portReadState.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ source: 'device-rest', error: 'connect ETIMEDOUT' }),
    }));
  });

  it('takes an IP from a DHCP snooping binding when no ARP table has it, and stores PoE for powered ports', async () => {
    setDevices([directAosS]);
    mockSsh.getClientTables.mockResolvedValueOnce({
      ...AOS_S_TABLES,
      arp: 'IP ARP table\n\n  IP Address       MAC Address       Type    Port\n  ---------------  ----------------- ------- ----',
      dhcp: `${AOS_S_TABLES.dhcp.trimEnd()}\n  ${AOS_S_TABLES.macs.match(/(\w{6}-\w{6})\s+3\s/)[1]}     10.20.1.77      101  3         85000`,
      poe: AOS_S_TABLES.poe.replace(/( 3 .*?)0\.0 W   0\.0 W   Searching    0 /, '$16.2 W   5.9 W   Delivering   3 '),
    });
    await service.collectAll();

    const client = rowsOf('d-aoss').find((r) => r.port === '3');
    expect(client).toMatchObject({ ip: '10.20.1.77' });
    expect(client.sources).toEqual(['dhcp-snooping', 'mac-table']);
    const summary = stateOf('d-aoss').portSummary;
    expect(summary['3'].poe).toEqual({ status: 'delivering', pdClass: '3', powerW: 5.9 });
    expect(summary['4'].poe).toBeUndefined();
  });
});

describe('a cloud-managed AOS-S with SSH reads on', () => {
  it('reads its own tables over SSH and its cloud', async () => {
    const labCore = { ...mgmt, id: 'd-labcore', name: 'Lab-Core', sshClientReads: true };
    setDevices([labCore]);
    const summary = await service.collectAll();
    expect(summary.results[0]).toMatchObject({ status: 'ok', source: 'SSH' });
    expect(mockSsh.getClientTables).toHaveBeenCalledTimes(1);
    expect(mockProvider.listWiredClients).toHaveBeenCalledTimes(1);
    const rows = mockPrisma.portClient.createMany.mock.calls.map(([a]) => a.data).flat();
    expect(rows.find((r) => r.port === '3')).toMatchObject({ ip: '10.20.1.25' });
  });
});

describe('fleetAddresses: which IP a MAC gets when switches disagree', () => {
  const { fleetAddresses } = service;
  const mac = 'a8:20:66:11:75:83';
  const read = ({ arp = [], seen = [], bindings = [], cloud = null }) => ({
    read: { direct: { arp, bindings, observations: seen.map((m) => ({ mac: m })) }, cloud },
  });

  it("a router that still sees the MAC beats another's stale ARP entry, whatever the order", () => {
    const stale = read({ arp: [{ mac, ip: '192.168.20.172' }] });
    const live = read({ arp: [{ mac, ip: '172.16.10.101' }], seen: [mac] });
    expect(fleetAddresses([stale, live]).get(mac)).toEqual({ ip: '172.16.10.101', source: 'arp' });
    expect(fleetAddresses([live, stale]).get(mac)).toEqual({ ip: '172.16.10.101', source: 'arp' });
  });

  it('liveArp keeps only entries whose switch still sees the MAC', () => {
    const stale = read({ arp: [{ mac, ip: '192.168.20.172' }] });
    const live = read({ arp: [{ mac, ip: '172.16.10.101' }], seen: [mac] });
    expect([...service.liveArp([stale, live])]).toEqual([[mac, '172.16.10.101']]);
    expect(service.liveArp([stale]).size).toBe(0);
  });

  it('a DHCP snooping binding beats a stale ARP entry; a stale entry beats nothing', () => {
    const stale = read({ arp: [{ mac, ip: '192.168.20.172' }] });
    expect(fleetAddresses([stale, read({ bindings: [{ mac, ip: '172.16.10.101' }] })]).get(mac))
      .toEqual({ ip: '172.16.10.101', source: 'dhcp-snooping' });
    expect(fleetAddresses([stale]).get(mac)).toEqual({ ip: '192.168.20.172', source: 'arp' });
    expect(fleetAddresses([read({ cloud: [{ mac, ip: '10.0.0.9' }] })]).get(mac)).toEqual({ ip: '10.0.0.9', source: 'arp' });
  });
});

describe('follow-up read for a watched address', () => {
  const watched = require('../../src/services/watched-device.service');
  afterEach(() => jest.restoreAllMocks());

  it('a one-switch read that saw a watched device without an address queues a read of every switch', async () => {
    setDevices([studio]);
    const wanted = jest.spyOn(watched, 'addressesWanted').mockResolvedValue(['Yorktown']);
    const summary = await service.collectAll({ deviceIds: ['d-studio'], trigger: 'manual' });
    expect(wanted).toHaveBeenCalledWith(['d-studio'], expect.any(Set));
    expect(summary.followUp).toBe(true);
    expect(mockQueue.add).toHaveBeenCalledWith('collect', expect.objectContaining({ deviceIds: null, triggeredBy: 'follow-up' }), { attempts: 1 });
  });

  it('a full read never queues another, and one already waiting is enough', async () => {
    setDevices([studio]);
    const wanted = jest.spyOn(watched, 'addressesWanted').mockResolvedValue(['Yorktown']);
    await service.collectAll();
    expect(wanted).not.toHaveBeenCalled();
    mockQueue.getWaiting.mockResolvedValueOnce([{ name: 'collect', data: { deviceIds: null } }]);
    const summary = await service.collectAll({ deviceIds: ['d-studio'], trigger: 'manual' });
    expect(summary.followUp).toBe(false);
    expect(mockQueue.add).not.toHaveBeenCalled();
  });

  it('nothing wanted, nothing queued', async () => {
    setDevices([studio]);
    jest.spyOn(watched, 'addressesWanted').mockResolvedValue([]);
    const summary = await service.collectAll({ deviceIds: ['d-studio'], trigger: 'manual' });
    expect(summary.followUp).toBeUndefined();
    expect(mockQueue.add).not.toHaveBeenCalled();
  });
});

describe('read failures are filed under the source that failed', () => {
  // A Central-managed CX switch with no linked credential: only its cloud is tried.
  const noCredCx = { ...studio, id: 'no-cred', name: 'Lab-Edge2' };

  it('a cloud failure on a switch whose REST read was never tried is a cloud error, not a device one', async () => {
    setDevices([noCredCx]);
    mockProvider.listWiredClients.mockRejectedValueOnce(new Error('Unable to connect to Aruba Central'));
    const summary = await service.collectAll();

    expect(summary).toMatchObject({ ok: 0, failed: 1 });
    const filed = mockPrisma.portReadState.upsert.mock.calls.map(([a]) => [a.create.source, a.create.error]);
    expect(filed).toEqual([['cloud', 'Unable to connect to Aruba Central']]);
    // A device-rest row that never succeeded (the old misfiled error) goes away.
    expect(mockPrisma.portReadState.deleteMany).toHaveBeenCalledWith({
      where: { deviceId: 'no-cred', source: { in: ['device-rest'] }, lastSuccessAt: null },
    });
  });

  it('a cloud failure is recorded even when the switch itself was read', async () => {
    setDevices([studio]);
    mockProvider.listWiredClients.mockRejectedValueOnce(new Error('Central 503'));
    const summary = await service.collectAll();

    expect(summary.results[0]).toMatchObject({ status: 'ok', source: 'AOS-CX REST' });
    const filed = mockPrisma.portReadState.upsert.mock.calls.map(([a]) => [a.create.source, a.create.error]);
    expect(filed).toEqual(expect.arrayContaining([['device-rest', null], ['cloud', 'Central 503']]));
  });

  it('a cloud that answers again clears the error left on its row', async () => {
    setDevices([studio]);
    await service.collectAll();
    expect(mockPrisma.portReadState.updateMany).toHaveBeenCalledWith({
      where: { deviceId: 'd-studio', source: 'cloud', error: { not: null } },
      data: expect.objectContaining({ error: null }),
    });
  });

  it('a switch with nothing to read records no failure', async () => {
    setDevices([noReader, { ...directAosS, id: 'no-cred' }, { ...studio, id: 'no-cred', managementMode: 'direct' }]);
    const summary = await service.collectAll();

    expect(summary).toMatchObject({ ok: 0, failed: 0, skipped: 3 });
    expect(mockSsh.getClientTables).not.toHaveBeenCalled();
    expect(mockPrisma.portReadState.upsert).not.toHaveBeenCalled();
  });
});

describe('clientSourcePlan', () => {
  const { clientSourcePlan } = service;
  it('says a platform with no reader is unsupported', () => {
    expect(clientSourcePlan(noReader)).toEqual({ supported: false, platform: 'meraki', sources: [], sshOptIn: null });
    // An unclassified switch: guessing a CLI dialect is worse than "unsupported".
    expect(clientSourcePlan({ type: 'switch', vendor: 'other', managementMode: 'direct', ipAddress: '10.0.0.9' })).toMatchObject({ supported: false });
  });

  it('AOS-S and IOS are read over SSH, Junos over NETCONF with SSH behind it', () => {
    const ready = { hasCredential: true };
    expect(clientSourcePlan(directAosS, ready).sources).toEqual([{ source: 'ssh', ready: true, note: null }]);
    expect(clientSourcePlan({ ...directAosS, vendor: 'cisco', platform: 'ios-xe' }, ready).sources).toEqual([{ source: 'ssh', ready: true, note: null }]);
    expect(clientSourcePlan(directJunos, ready).sources.map((x) => [x.source, x.ready])).toEqual([['device-rest', true], ['ssh', true]]);
    expect(clientSourcePlan(directAosS).sources).toEqual([
      { source: 'ssh', ready: false, note: 'needs a linked device credential', missing: ['credential'] },
    ]);
  });

  it('the cloud source is not ready when the switch\'s cloud reports no wired clients', () => {
    const meraki = { type: 'switch', vendor: 'cisco', platform: 'meraki', managementMode: 'cloud' };
    expect(clientSourcePlan(meraki).sources).toEqual([{ source: 'cloud', ready: true, note: null }]); // unknown: tried
    expect(clientSourcePlan(meraki, { cloudClients: { supported: true, label: 'Meraki' } }).sources[0].ready).toBe(true);
    expect(clientSourcePlan(meraki, { cloudClients: { supported: false, label: 'Some Cloud' } }).sources)
      .toEqual([{ source: 'cloud', ready: false, note: "Some Cloud doesn't report wired clients" }]);
  });

  it('a cloud-managed AOS-S or Junos switch offers the SSH opt-in, and reads SSH once it is on', () => {
    const cloudAosS = { ...directAosS, managementMode: 'cloud' };
    expect(clientSourcePlan(cloudAosS, { hasCredential: true }).sshOptIn).toEqual({ available: true, enabled: false });
    const on = clientSourcePlan({ ...cloudAosS, sshClientReads: true }, { hasCredential: true });
    expect(on.sshOptIn).toEqual({ available: true, enabled: true });
    expect(on.sources.map((x) => [x.source, x.ready])).toEqual([['ssh', true], ['cloud', true]]);
    expect(clientSourcePlan({ ...cloudAosS, sshClientReads: true }).sources[0])
      .toEqual({ source: 'ssh', ready: false, note: 'needs a linked device credential', missing: ['credential'] });
    expect(clientSourcePlan({ ...directJunos, managementMode: 'cloud' }).sshOptIn).toEqual({ available: true, enabled: false });
    expect(clientSourcePlan(studio).sshOptIn).toBeNull();
    expect(clientSourcePlan(directAosS).sshOptIn).toBeNull();
  });

  it('a cloud-managed switch is never offered SSH', () => {
    expect(clientSourcePlan({ ...directAosS, managementMode: 'cloud' }, { hasCredential: true }).sources.map((x) => x.source)).toEqual(['cloud']);
    expect(clientSourcePlan({ ...directJunos, managementMode: 'cloud' }, { hasCredential: true }).sources.map((x) => x.source))
      .toEqual(['device-rest', 'cloud']);
  });

  it('names what an AOS-CX switch needs before its own tables can be read', () => {
    const plan = clientSourcePlan({ ...studio, managementMode: 'direct' }, { hasCredential: false });
    expect(plan).toEqual({
      supported: true,
      platform: 'aos-cx',
      sources: [{ source: 'device-rest', ready: false, note: 'needs a linked device credential', missing: ['credential'] }],
      sshOptIn: null,
    });
    expect(clientSourcePlan({ ...studio, managementMode: 'direct' }, { hasCredential: true }).sources[0].ready).toBe(true);
  });

  it('a cloud-managed switch also has its cloud; without an IP its own tables are named as missing', () => {
    expect(clientSourcePlan(studio, { hasCredential: true }).sources.map((x) => x.source)).toEqual(['device-rest', 'cloud']);
    expect(clientSourcePlan({ ...studio, ipAddress: null }, { hasCredential: true }).sources).toEqual([
      { source: 'device-rest', ready: false, note: 'needs an IP address', missing: ['ip'] },
      { source: 'cloud', ready: true, note: null },
    ]);
    expect(clientSourcePlan({ ...studio, ipAddress: null }).sources[0].missing).toEqual(['ip', 'credential']);
    // Only its cloud ever reads it: nothing is missing.
    expect(clientSourcePlan({ ...directAosS, managementMode: 'cloud', ipAddress: null }).sources)
      .toEqual([{ source: 'cloud', ready: true, note: null }]);
  });
});

describe('link-down events', () => {
  it('end the port sightings between runs', async () => {
    service.start();
    mockPrisma.portClient.findMany.mockResolvedValue([{ id: 'r1', deviceId: 'd-studio', port: '1/1/4', state: 'present' }]);
    deviceEvents.events.emit('recorded', {
      deviceId: 'd-studio', type: 'port.link.down', port: '1/1/4', occurredAt: '2026-11-10T02:00:00Z',
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockPrisma.portClient.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: expect.objectContaining({ state: 'gone', goneReason: 'link-down' }),
    });
  });

  it('ignore other events', async () => {
    service.start();
    deviceEvents.events.emit('recorded', { deviceId: 'd-studio', type: 'port.link.up', port: '1/1/4' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockPrisma.portClient.update).not.toHaveBeenCalled();
  });
});
