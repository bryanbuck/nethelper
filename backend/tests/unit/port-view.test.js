/**
 * Port Identity read/note side (services/ports/port-view.service.js), with
 * Prisma mocked.
 */
const mockPrisma = {
  device: { findUnique: jest.fn(), findMany: jest.fn(async () => []) },
  portReadState: { findMany: jest.fn(async () => []) },
  portClient: { findMany: jest.fn(async () => []) },
  portNote: {
    findMany: jest.fn(async () => []), findUnique: jest.fn(async () => null), upsert: jest.fn(), delete: jest.fn(),
  },
  portNoteRevision: { create: jest.fn(), findMany: jest.fn(async () => []) },
  deviceLink: { findMany: jest.fn(async () => []) },
  deviceTopologyState: { findUnique: jest.fn(async () => null) },
  cloudAlarm: { findMany: jest.fn(async () => []) },
  apiCredential: { findUnique: jest.fn(async () => null) },
  $queryRaw: jest.fn(async () => []),
};
mockPrisma.$transaction = jest.fn(async (arg) => (typeof arg === 'function' ? arg(mockPrisma) : Promise.all(arg)));

jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/ports/port-client.service', () => ({ intervalMs: 30 * 60 * 1000 }));
const mockExpected = { reconcile: jest.fn(async () => ({ missing: 0 })) };
jest.mock('../../src/services/ports/expected-alerts', () => mockExpected);
const mockForDevice = jest.fn();
jest.mock('../../src/services/cloud-providers/cloud-provider-factory', () => ({ forDevice: (...args) => mockForDevice(...args) }));

const portView = require('../../src/services/ports/port-view.service');

const { comparePorts, PortError } = portView;
const NOW = new Date('2026-11-10T12:00:00Z');
const ago = (min) => new Date(NOW.getTime() - min * 60 * 1000);
const DEVICE = { id: 'd1', name: 'Sw-Studio' };

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.device.findUnique.mockResolvedValue(DEVICE);
  // Back to empty tables: clearAllMocks keeps implementations set by a test.
  for (const fn of [mockPrisma.device.findMany, mockPrisma.portReadState.findMany, mockPrisma.portClient.findMany,
    mockPrisma.portNote.findMany, mockPrisma.portNoteRevision.findMany, mockPrisma.deviceLink.findMany, mockPrisma.$queryRaw,
    mockPrisma.cloudAlarm.findMany]) {
    fn.mockResolvedValue([]);
  }
  mockPrisma.portNote.findUnique.mockResolvedValue(null);
  mockPrisma.deviceTopologyState.findUnique.mockResolvedValue(null);
});

describe('comparePorts', () => {
  it('sorts ports by position, LAGs last', () => {
    expect(['1/1/10', 'lag1', '1/1/2', '1/1/1', 'ge-0/0/10', 'ge-0/0/2', 'mge-0/0/0'].sort(comparePorts))
      .toEqual(['1/1/1', '1/1/2', '1/1/10', 'mge-0/0/0', 'ge-0/0/2', 'ge-0/0/10', 'lag1']);
  });
});

describe('sourcePlan', () => {
  const cloudSwitch = { id: 'd2', name: 'MS-1', type: 'switch', vendor: 'cisco', platform: 'meraki', managementMode: 'cloud', cloudIntegrationId: 'int-1' };

  it('asks a cloud-managed switch\'s provider whether it reports wired clients', async () => {
    mockForDevice.mockResolvedValueOnce({ label: 'Cisco Meraki "Lab"', supports: (c) => c !== 'wired-clients' });
    expect((await portView.sourcePlan(cloudSwitch)).sources)
      .toEqual([{ source: 'cloud', ready: false, note: 'Cisco Meraki "Lab" doesn\'t report wired clients' }]);

    mockForDevice.mockResolvedValueOnce({ label: 'M', supports: () => true });
    expect((await portView.sourcePlan(cloudSwitch)).sources[0].ready).toBe(true);
  });

  it('a provider that can\'t be built leaves the cloud to be tried; a direct switch never asks', async () => {
    mockForDevice.mockRejectedValueOnce(new Error('integration gone'));
    expect((await portView.sourcePlan(cloudSwitch)).sources[0].ready).toBe(true);
    await portView.sourcePlan({ ...cloudSwitch, managementMode: 'direct', platform: 'ios-xe' });
    expect(mockForDevice).toHaveBeenCalledTimes(1);
  });
});

describe('accessProblem', () => {
  const cx = {
    id: 'd3', name: 'Sw-A', type: 'switch', vendor: 'aruba', platform: 'aos-cx', managementMode: 'cloud', ipAddress: '192.0.2.3', apiCredentialId: 'cred-1',
  };
  const REJECTED = 'The switch rejected the username or password (HTTP 401: Login failed.)';
  const row = (source, over = {}) => ({
    source, readAt: ago(5), lastSuccessAt: ago(5), createdAt: ago(1000), error: null, portSummary: {}, ...over,
  });
  const problemOf = async (device, states) => {
    mockPrisma.device.findUnique.mockResolvedValue(device);
    mockPrisma.portReadState.findMany.mockResolvedValue(states);
    mockForDevice.mockResolvedValue({ label: 'Aruba Central', supports: () => true });
    return (await portView.getPorts(device.id, { now: NOW })).accessProblem;
  };
  beforeEach(() => {
    mockPrisma.apiCredential.findUnique.mockResolvedValue({ id: 'cred-1', name: 'Switches', _count: { devices: 4 } });
  });

  it('is null while the switch reads, or fails for another reason', async () => {
    expect(await problemOf(cx, [row('device-rest')])).toBeNull();
    expect(await problemOf(cx, [row('device-rest', { error: 'timeout of 30000ms exceeded' }), row('cloud')])).toBeNull();
    expect(mockPrisma.apiCredential.findUnique).not.toHaveBeenCalled();
  });

  it('names a missing credential or IP, over an old rejection', async () => {
    const states = [row('device-rest', { error: REJECTED }), row('cloud')];
    expect(await problemOf({ ...cx, apiCredentialId: null }, states))
      .toEqual({ code: 'missing', missing: ['credential'], at: null, cloudCovers: true, credential: null });
    expect(await problemOf({ ...cx, ipAddress: null }, states)).toMatchObject({ code: 'missing', missing: ['ip'] });
    expect(await problemOf({ ...cx, managementMode: 'direct', apiCredentialId: null }, [])).toMatchObject({ code: 'missing', cloudCovers: false });
  });

  it('names a rejected credential without its username or secrets', async () => {
    const states = [row('device-rest', { error: REJECTED, lastSuccessAt: null }), row('cloud')];
    expect(await problemOf(cx, states)).toEqual({
      code: 'rejected', missing: [], at: ago(5), cloudCovers: true, credential: { id: 'cred-1', name: 'Switches', deviceCount: 4 },
    });
    expect(Object.keys(mockPrisma.apiCredential.findUnique.mock.calls[0][0].select).sort()).toEqual(['_count', 'id', 'name']);
    expect((await problemOf(cx, [states[0], row('cloud', { error: 'HTTP 500' })])).cloudCovers).toBe(false);
  });

  it('only the newest direct read counts (Junos: NETCONF back on after an SSH rejection)', async () => {
    const junos = { ...cx, vendor: 'juniper', platform: 'junos', managementMode: 'direct' };
    const ssh = row('ssh', { readAt: ago(60), error: 'SSH connection failed: the device rejected the username or password (x)' });
    expect(await problemOf(junos, [ssh, row('device-rest')])).toBeNull();
    expect(await problemOf(junos, [ssh, row('device-rest', { readAt: ago(90) })])).toMatchObject({ code: 'rejected' });
  });

  it('a switch only its cloud reads has none', async () => {
    expect(await problemOf({ ...cx, platform: 'aos-s', apiCredentialId: null }, [row('cloud')])).toBeNull();
  });
});

describe('getPorts', () => {
  it('shows STP state from the read, and active cloud alarms on the port they name', async () => {
    const stp = { state: 'blocking', role: 'Alternate', inconsistent: ['Root Guard'], instances: ['mstp,0'] };
    mockPrisma.portReadState.findMany.mockResolvedValue([{
      source: 'device-rest', readAt: ago(5), lastSuccessAt: ago(5), createdAt: ago(60), error: null,
      portSummary: { '1/1/25': { label: '1/1/25', macCount: 0, uplink: false, linkUp: true, stp } },
    }]);
    const alarm = {
      id: 'a1', name: 'Inconsistent STP Port', severity: 'warning', provider: 'aruba_central', raisedAt: ago(10),
      summary: 'Switch Sw-CoreA port 1/1/25 is blocked by STP due to inconsistent state, reason: Root Guard.',
    };
    const siteWide = { ...alarm, id: 'a2', name: 'High CPU', summary: 'Switch Sw-CoreA CPU above 90%' };
    mockPrisma.cloudAlarm.findMany.mockResolvedValue([alarm, siteWide]);
    const { ports } = await portView.getPorts('d1', { now: NOW });
    const p25 = ports.find((p) => p.port === '1/1/25');
    expect(p25.stp).toEqual(stp);
    expect(p25.cloudAlarms).toEqual([alarm]);
    expect(mockPrisma.cloudAlarm.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { deviceId: 'd1', status: 'active' } }));
  });

  it('alarmPorts reads the port out of common summary wordings', () => {
    const keys = (summary) => [...portView.alarmPorts({ summary })];
    expect(keys('Switch X port 1/1/25 is blocked by STP')).toEqual(['1/1/25']);
    expect(keys('PoE fault on interface ge-0/0/3')).toEqual(['ge-0/0/3']);
    expect(keys('Port 24 is flapping')).toEqual(['24']);
    expect(keys('Switch X CPU above 90%')).toEqual([]);
  });

  it('alarmPorts also takes the ports an alarm lists in data.ports (Meraki)', () => {
    expect([...portView.alarmPorts({ name: 'BPDU guard', data: { ports: ['7', 'Port 8'] } })].sort()).toEqual(['7', '8']);
    expect([...portView.alarmPorts({ name: 'x', data: null })]).toEqual([]);
  });

  it('merges read summaries, sightings, notes, neighbors and VLANs per port', async () => {
    mockPrisma.portReadState.findMany.mockResolvedValue([{
      source: 'device-rest', readAt: ago(5), lastSuccessAt: ago(5), createdAt: ago(60 * 24 * 40), error: null,
      portSummary: {
        '1/1/4': { label: '1/1/4', description: 'IP Phone + USB-C dock', macCount: 2, uplink: false, linkUp: true },
        '1/1/13': { label: '1/1/13', macCount: 56, uplink: true, linkUp: true },
        '1/1/9': { label: '1/1/9', macCount: 0, uplink: false, linkUp: false },
      },
    }]);
    mockPrisma.portClient.findMany.mockResolvedValue([
      { id: 'c1', port: '1/1/4', mac: 'aa:00:00:00:00:01', state: 'present', firstSeen: ago(100), lastSeen: ago(5), sources: ['mac-table'] },
      { id: 'c2', port: '1/1/4', mac: 'aa:00:00:00:00:02', state: 'gone', goneAt: ago(60), goneReason: 'link-down', lastSeen: ago(90) },
      { id: 'c3', port: '1/1/9', mac: 'aa:00:00:00:00:03', state: 'gone', goneAt: ago(60 * 24 * 20), goneReason: 'omitted', lastSeen: ago(60 * 24 * 20) },
      { id: 'c4', port: '1/1/9', mac: 'aa:00:00:00:00:04', state: 'gone', goneAt: ago(60 * 24 * 25), goneReason: 'omitted', lastSeen: ago(60 * 24 * 25) },
    ]);
    mockPrisma.portNote.findMany.mockResolvedValue([{
      port: '1/1/4', portLabel: '1/1/4', label: 'Desk 3', kind: 'auto', expectedMac: 'aa:00:00:00:00:01', updatedAt: ago(10), updatedBy: { id: 'u1', name: 'Admin' },
    }]);
    mockPrisma.deviceLink.findMany.mockResolvedValue([{
      localPort: '1/1/13', remoteSysName: 'Sw-CoreA', remoteMac: 'bb:00:00:00:00:01', remoteCapabilities: ['bridge', 'router'], source: 'lldp',
    }]);
    mockPrisma.device.findMany.mockResolvedValue([{ id: 'core', name: 'Sw-CoreA', macAddress: 'BB-00-00-00-00-01' }]);
    mockPrisma.deviceTopologyState.findUnique.mockResolvedValue({
      vlans: { vlans: [], ports: { '1/1/4': { port: '1/1/4', mode: 'access', untagged: 20, tagged: [18] } }, routed: [] },
    });

    const view = await portView.getPorts('d1', { now: NOW });

    expect(view.ports.map((p) => p.port)).toEqual(['1/1/4', '1/1/9', '1/1/13']);
    const [phone, idle, uplink] = view.ports;
    expect(phone).toMatchObject({
      description: 'IP Phone + USB-C dock', linkUp: true, note: { label: 'Desk 3', updatedBy: { name: 'Admin' } },
      expected: { mac: 'aa:00:00:00:00:01', present: true }, vlan: { mode: 'access', untagged: 20, tagged: [18] }, goneCount: 1,
    });
    expect(phone.clients.map((c) => [c.id, c.freshness])).toEqual([['c1', 'confirmed'], ['c2', 'gone']]);
    // Nothing live and nothing gone this week: still shows who was there last.
    expect(idle.clients.map((c) => c.id)).toEqual(['c3']);
    expect(idle.goneCount).toBe(2);
    expect(uplink).toMatchObject({ uplink: true, kind: { kind: 'uplink' }, neighbors: [{ sysName: 'Sw-CoreA', device: { id: 'core' } }] });
    expect(view.observingSince).toEqual(ago(60 * 24 * 40));
  });

  it('calls clients stale once reads have failed for twice the interval', async () => {
    mockPrisma.portReadState.findMany.mockResolvedValue([{
      source: 'device-rest', readAt: ago(5), lastSuccessAt: ago(90), createdAt: ago(1000), error: 'ETIMEDOUT', portSummary: {},
    }]);
    mockPrisma.portClient.findMany.mockResolvedValue([{ id: 'c1', port: '1/1/4', mac: 'aa:00:00:00:00:01', state: 'present', lastSeen: ago(90) }]);
    const view = await portView.getPorts('d1', { now: NOW });
    expect(view.ports[0].clients[0]).toMatchObject({ freshness: 'stale' });
    expect(view.reads).toEqual([expect.objectContaining({ error: 'ETIMEDOUT' })]);
  });

  it('a note alone makes a port appear (a switch nothing reads)', async () => {
    mockPrisma.portNote.findMany.mockResolvedValue([{ port: '2', portLabel: '2', label: 'Printer', kind: 'auto' }]);
    const view = await portView.getPorts('d1', { now: NOW });
    expect(view.ports).toEqual([expect.objectContaining({ port: '2', label: '2', note: expect.objectContaining({ label: 'Printer' }) })]);
  });

  it('404s for an unknown device', async () => {
    mockPrisma.device.findUnique.mockResolvedValue(null);
    await expect(portView.getPorts('nope')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('notes', () => {
  it('cleanNote trims, normalizes the MAC, and rejects bad values', () => {
    expect(portView.cleanNote({ label: '  Room 214 ', expectedMac: 'AA-BB-CC-00-11-22', kind: '', bogus: 'x' }))
      .toEqual({ label: 'Room 214', expectedMac: 'aa:bb:cc:00:11:22', kind: 'auto' });
    expect(() => portView.cleanNote({ kind: 'printer' })).toThrow(PortError);
    expect(() => portView.cleanNote({ label: 'x'.repeat(65) })).toThrow(/64/);
    expect(() => portView.cleanNote({ expectedMac: 'nope' })).toThrow(/MAC/);
  });

  it('setNote upserts by normalized port and writes a revision with the values after', async () => {
    mockPrisma.portNote.upsert.mockImplementation(async ({ create }) => ({ ...create, updatedAt: NOW, updatedBy: { id: 'u1', name: 'Admin' } }));
    const note = await portView.setNote('d1', 'GigabitEthernet1/0/4', { label: 'Desk 3', portLabel: 'Gi1/0/4' }, 'u1');

    const args = mockPrisma.portNote.upsert.mock.calls[0][0];
    expect(args.where).toEqual({ deviceId_port: { deviceId: 'd1', port: 'gi1/0/4' } });
    expect(args.create).toMatchObject({ portLabel: 'Gi1/0/4', label: 'Desk 3', updatedById: 'u1' });
    expect(mockPrisma.portNoteRevision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ port: 'gi1/0/4', action: 'set', values: expect.objectContaining({ label: 'Desk 3' }), userId: 'u1' }),
    });
    expect(note).toMatchObject({ label: 'Desk 3', updatedBy: { name: 'Admin' } });
  });

  it('a save that leaves nothing in the note clears it', async () => {
    mockPrisma.portNote.findUnique.mockResolvedValue({ id: 'n1', label: 'Desk 3', kind: 'auto' });
    expect(await portView.setNote('d1', '1/1/4', { label: '' }, 'u1')).toBeNull();
    expect(mockPrisma.portNote.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.portNote.delete).toHaveBeenCalledWith({ where: { id: 'n1' } });
    expect(mockPrisma.portNoteRevision.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'clear' }) });
  });

  it('a pin set, changed or removed resolves the alerts it no longer explains, never opening one', async () => {
    mockPrisma.portNote.upsert.mockImplementation(async ({ create }) => ({ ...create, updatedAt: NOW, updatedBy: null }));
    await portView.setNote('d1', '1/1/4', { label: 'Desk 3' }, 'u1');
    expect(mockExpected.reconcile).not.toHaveBeenCalled();

    await portView.setNote('d1', '1/1/4', { expectedMac: 'AA-BB-CC-00-00-01' }, 'u1');
    expect(mockExpected.reconcile).toHaveBeenCalledWith(['d1'], { raise: false });

    mockExpected.reconcile.mockClear();
    mockPrisma.portNote.findUnique.mockResolvedValue({ id: 'n1', kind: 'auto', expectedMac: 'aa:bb:cc:00:00:01' });
    await portView.clearNote('d1', '1/1/4', 'u1');
    expect(mockExpected.reconcile).toHaveBeenCalledWith(['d1'], { raise: false });
  });

  it('clearNote on a port without a note does nothing', async () => {
    expect(await portView.clearNote('d1', '1/1/4', 'u1')).toBe(false);
    expect(mockPrisma.portNoteRevision.create).not.toHaveBeenCalled();
  });
});

describe('search', () => {
  const rawSql = () => mockPrisma.$queryRaw.mock.calls.map(([strings]) => strings.join('?'));

  it('matches a MAC fragment in any spelling through the raw query', async () => {
    mockPrisma.$queryRaw.mockResolvedValueOnce([{ id: 'c1' }]).mockResolvedValueOnce([{ id: 'c2' }]);
    mockPrisma.portClient.findMany.mockResolvedValue([]);
    await portView.search('AA-BB.CC');
    expect(mockPrisma.$queryRaw.mock.calls[0].slice(1)).toEqual(['%aabbcc%']);
    expect(mockPrisma.portClient.findMany.mock.calls[0][0].where.OR).toEqual(expect.arrayContaining([{ id: { in: ['c1', 'c2'] } }]));
  });

  it('matches what a cloud classifies a client as and its LLDP name', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([{ id: 'cam' }]);
    await portView.search('camera');
    expect(rawSql()).toHaveLength(1); // no MAC query for a word
    expect(rawSql()[0]).toMatch(/"profile"->>'os' ILIKE/);
    expect(rawSql()[0]).toMatch(/"lldp"->>'sysName' ILIKE/);
    expect(mockPrisma.$queryRaw.mock.calls[0].slice(1)).toEqual(['%camera%', '%camera%', '%camera%', '%camera%']);
    expect(mockPrisma.portClient.findMany.mock.calls[0][0].where.OR).toEqual(expect.arrayContaining([{ id: { in: ['cam'] } }]));
  });

  it('escapes LIKE wildcards in the text', async () => {
    await portView.search('50%_off');
    expect(mockPrisma.$queryRaw.mock.calls[0][1]).toBe('%50\\%\\_off%');
  });

  it('matches an IP prefix and text fields, but not MAC for plain words', async () => {
    await portView.search('192.168.20');
    expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
    expect(mockPrisma.portClient.findMany.mock.calls[0][0].where.OR).toEqual(expect.arrayContaining([{ ip: { startsWith: '192.168.20' } }]));
    await portView.search('printer');
    expect(rawSql().some((sql) => sql.includes('replace("mac"'))).toBe(false);
    const noteWhere = mockPrisma.portNote.findMany.mock.calls[1][0].where.OR;
    expect(noteWhere).toEqual(expect.arrayContaining([{ label: { contains: 'printer', mode: 'insensitive' } }]));
    expect(noteWhere.some((c) => 'expectedMac' in c)).toBe(false);
  });

  it('returns each client\'s VLAN (the map\'s endpoint trace starts there)', async () => {
    mockPrisma.portClient.findMany.mockResolvedValueOnce([{
      mac: 'aa:bb:cc:00:00:01', ip: '10.0.10.5', vlan: 10, port: '1/1/7', portLabel: '1/1/7', state: 'present', device: { id: 'sw', name: 'Sw-A' },
    }]);
    const { clients } = await portView.search('printer');
    expect(clients[0]).toMatchObject({ vlan: 10, ip: '10.0.10.5', device: { id: 'sw' } });
  });

  it('refuses a one-character search', async () => {
    await expect(portView.search('a')).rejects.toBeInstanceOf(PortError);
  });
});
