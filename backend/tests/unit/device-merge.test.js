/**
 * Duplicate devices: sync adopting a serial-less row by MAC, duplicate
 * grouping, and merging rows. Prisma and the live monitor are mocked.
 */
const calls = [];
const mockRows = new Map(); // id -> row, so tx.device.update returns the full row like Prisma
const mockTxRows = {}; // model -> rows tx.<model>.findMany returns
const mockTx = new Proxy({}, {
  get: (_, model) => (model === '$executeRaw'
    ? jest.fn(async (strings, ...values) => {
      calls.push(['$executeRaw', { sql: strings.join('?'), values }]);
      return 0;
    })
    : new Proxy({}, {
    get: (__, op) => jest.fn(async (args) => {
      calls.push([`${model}.${op}`, args]);
      if (model === 'device' && op === 'update') return { ...mockRows.get(args.where.id), ...args.data };
      if (op === 'findMany') return mockTxRows[model] || [];
      return { count: 0 };
    }),
  })),
});
const mockPrisma = {
  device: { findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn(), create: jest.fn() },
  backupSchedule: { findMany: jest.fn(async () => []) },
  $transaction: jest.fn(async (fn) => fn(mockTx)),
};
const mockMonitor = {
  forget: jest.fn(async () => {}),
  refresh: jest.fn(async () => {}),
  setAlwaysOn: jest.fn(async () => {}),
  getMonitor: jest.fn(() => null),
};

jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
jest.mock('../../src/services/live/state-monitor.service', () => mockMonitor);
jest.mock('../../src/services/cloud-providers/cloud-provider-factory', () => ({ activeProviders: jest.fn() }));
// Nothing to ask by default; tests that need a cloud/device answer set it.
const mockIdentity = { resolve: jest.fn(async () => null) };
jest.mock('../../src/services/device-identity.service', () => mockIdentity);

const deviceMerge = require('../../src/services/device-merge.service');
const { groupDuplicates, mergedFields, rewriteSelection, rewriteElementDeviceIds, rewriteLayoutPositions, rewriteCloudLinks, MergeError } = deviceMerge;
const deviceService = require('../../src/services/device.service');

const direct = (over = {}) => ({
  id: 'd-direct', name: 'sw-core', serial: null, ipAddress: '10.0.0.2', macAddress: null,
  managementMode: 'direct', cloudIntegrationId: null, apiCredentialId: 'cred-1',
  liveMonitoring: true, metadata: {}, deviceGroups: [], createdAt: new Date(1), ...over,
});
const cloud = (over = {}) => ({
  id: 'd-cloud', name: 'sw-core', serial: 'SG123', ipAddress: '10.0.0.2', macAddress: 'AA-BB-CC-00-11-22',
  managementMode: 'cloud', cloudIntegrationId: 'int-1', cloudStatus: 'online', vendor: 'aruba',
  platform: 'aos-cx', model: '6200F', firmwareVersion: '10.16', apiCredentialId: null,
  liveMonitoring: false, metadata: { site: 'HQ' }, deviceGroups: [{ id: 'g1' }], createdAt: new Date(2), ...over,
});

beforeEach(() => {
  calls.length = 0;
  jest.clearAllMocks();
});

describe('groupDuplicates', () => {
  it('groups a serial-less row with a cloud row on the same IP', () => {
    const groups = groupDuplicates([direct({ name: 'core-sw' }), cloud(), { id: 'other', serial: 'X', ipAddress: '10.0.0.9' }]);
    expect(groups).toHaveLength(1);
    expect(groups[0].reason).toBe('ip');
    expect(groups[0].key).toBe('d-cloud,d-direct');
  });

  it('groups on MAC regardless of format', () => {
    const groups = groupDuplicates([direct({ macAddress: 'aa:bb:cc:00:11:22', ipAddress: '10.9.9.9' }), cloud()]);
    expect(groups).toEqual([expect.objectContaining({ reason: 'mac' })]);
  });

  it('offers same name + IP even with a placeholder serial, flagging the conflict', () => {
    const handAdded = direct({ serial: 'STUDIO', macAddress: 'cc:Cc:cc:Cc:Cc:Cc', managementMode: 'cloud' });
    const groups = groupDuplicates([handAdded, cloud({ name: 'SW-CORE ' })]);
    expect(groups).toEqual([expect.objectContaining({ reason: 'name-ip', serialConflict: true })]);
  });

  it('ignores differently named serialed rows sharing an IP or MAC with conflicting serials', () => {
    expect(groupDuplicates([cloud(), cloud({ id: 'b', name: 'sw-edge', serial: 'OTHER', macAddress: null })])).toEqual([]);
    expect(groupDuplicates([cloud(), cloud({ id: 'b', name: 'sw-edge', serial: 'OTHER' })])).toEqual([]);
  });
});

describe('mergedFields', () => {
  it('keeping the direct row takes cloud ownership and the serial from the cloud row', () => {
    const data = mergedFields(direct(), [cloud()]);
    expect(data).toMatchObject({
      serial: 'SG123', macAddress: 'AA-BB-CC-00-11-22', managementMode: 'cloud',
      cloudIntegrationId: 'int-1', cloudStatus: 'online', platform: 'aos-cx', metadata: { site: 'HQ' },
    });
    expect(data).not.toHaveProperty('apiCredentialId'); // target already has one
    expect(data).not.toHaveProperty('name');
  });

  it('keeping the cloud row inherits the credential and always-on monitoring', () => {
    const data = mergedFields(cloud(), [direct()]);
    expect(data).toMatchObject({ apiCredentialId: 'cred-1', liveMonitoring: true, managementMode: 'cloud' });
    expect(data).not.toHaveProperty('cloudIntegrationId');
  });
});

describe('watched devices and network gear', () => {
  const watched = (over = {}) => ({
    id: 'w1', name: 'ap-lobby', type: 'endpoint', serial: null, ipAddress: '10.0.0.9', macAddress: 'AA-BB-CC-00-11-22',
    managementMode: 'direct', cloudIntegrationId: null, apiCredentialId: null, liveMonitoring: false,
    category: 'other', alertWhenOffline: true, alertDelaySeconds: 900, metadata: {}, deviceGroups: [], createdAt: new Date(3), ...over,
  });

  it('refuses to keep a watched device in place of network gear, but absorbs one into it', () => {
    expect(deviceMerge.validate(watched(), [cloud()])).toMatch(/Keep the network device/);
    expect(deviceMerge.validate(cloud(), [watched()])).toBeNull();
    expect(deviceMerge.validate(watched(), [watched({ id: 'w2' })])).toBeNull();
  });

  it('a network target takes no watched settings; a watched target takes another watched row\'s', () => {
    const onGear = mergedFields(cloud(), [watched()]);
    expect(onGear).not.toHaveProperty('alertWhenOffline');
    expect(onGear).not.toHaveProperty('category');

    const kept = watched({ alertWhenOffline: false, alertDelaySeconds: null, category: null });
    const data = mergedFields(kept, [watched({ id: 'w2', category: 'printer' })]);
    expect(data).toMatchObject({ alertWhenOffline: true, alertDelaySeconds: 900, category: 'printer' });
  });

  it('carries the SSH client-reads opt-in between network rows', () => {
    expect(mergedFields(cloud(), [direct({ sshClientReads: true })])).toMatchObject({ sshClientReads: true });
    expect(mergedFields(cloud({ sshClientReads: true }), [direct()])).not.toHaveProperty('sshClientReads');
  });

  it('carries the SSH config-backup opt-in between network rows', () => {
    expect(mergedFields(cloud(), [direct({ sshConfigBackup: true })])).toMatchObject({ sshConfigBackup: true });
    expect(mergedFields(cloud({ sshConfigBackup: true }), [direct()])).not.toHaveProperty('sshConfigBackup');
  });
});

describe('mergedFields with a chosen identity', () => {
  it("replaces a placeholder serial and MAC with the identity row's", () => {
    const handAdded = direct({ serial: 'STUDIO', macAddress: 'cc:Cc:cc:Cc:Cc:Cc', model: '6200F' });
    const data = mergedFields(handAdded, [cloud()], { serial: 'SG123', macAddress: null, row: cloud() });
    expect(data).toMatchObject({
      serial: 'SG123', macAddress: 'AA-BB-CC-00-11-22', model: '6200F', managementMode: 'cloud', cloudIntegrationId: 'int-1',
    });
  });
});

describe('rewriteSelection', () => {
  it('replaces merged ids and de-duplicates', () => {
    expect(rewriteSelection({ mode: 'devices', deviceIds: ['a', 'b', 'c'] }, ['b'], 'a'))
      .toEqual({ mode: 'devices', deviceIds: ['a', 'c'] });
    expect(rewriteSelection({ mode: 'all' }, ['b'], 'a')).toBeNull();
  });
});

describe('rewriteElementDeviceIds', () => {
  const trigger = (config) => ({ id: 'n1', type: 'trigger', data: { label: 'Run', triggerType: 'schedule', config } });
  it('replaces merged ids in node configs and keeps the rest as stored', () => {
    const elements = [
      trigger({ cron: '0 * * * *', deviceIds: ['a', 'b', 'c'] }),
      { id: 'n2', type: 'action', data: { config: { deviceId: 'b', headers: [{ name: 'X', value: 'enc:zzz' }] } } },
      { id: 'e1', source: 'n1', target: 'n2' },
    ];
    const next = rewriteElementDeviceIds(elements, ['b'], 'a');
    expect(next[0].data.config).toEqual({ cron: '0 * * * *', deviceIds: ['a', 'c'] });
    expect(next[1].data.config).toEqual({ deviceId: 'a', headers: [{ name: 'X', value: 'enc:zzz' }] });
    expect(next[2]).toBe(elements[2]);
  });
  it('returns null when no node names a merged device', () => {
    expect(rewriteElementDeviceIds([trigger({ deviceIds: ['x'] })], ['b'], 'a')).toBeNull();
    expect(rewriteElementDeviceIds(null, ['b'], 'a')).toBeNull();
  });
});

describe('rewriteLayoutPositions', () => {
  it('drops merged positions; the kept device takes one when it had none', () => {
    expect(rewriteLayoutPositions({ 'device:b': { x: 5, y: 6 }, 'device:c': { x: 1, y: 1 } }, ['b'], 'a'))
      .toEqual({ 'device:a': { x: 5, y: 6 }, 'device:c': { x: 1, y: 1 } });
    expect(rewriteLayoutPositions({ 'device:a': { x: 0, y: 0 }, 'device:b': { x: 5, y: 6 } }, ['b'], 'a'))
      .toEqual({ 'device:a': { x: 0, y: 0 } });
    expect(rewriteLayoutPositions({ 'device:c': { x: 1, y: 1 } }, ['b'], 'a')).toBeNull();
  });
});

describe('rewriteCloudLinks', () => {
  it('moves a hand-drawn line to the kept device, which keeps its own when it had one', () => {
    const line = (id, label = null) => ({ node: `device:${id}`, label });
    expect(rewriteCloudLinks([line('b', 'ISP'), line('c')], ['b'], 'a')).toEqual([line('a', 'ISP'), line('c')]);
    expect(rewriteCloudLinks([line('a', 'mine'), line('b')], ['b'], 'a')).toEqual([line('a', 'mine')]);
    expect(rewriteCloudLinks([line('c')], ['b'], 'a')).toBeNull();
  });
});

describe('merge', () => {
  it('frees the serial first, re-points history, deletes sources, then updates the target', async () => {
    mockPrisma.device.findMany.mockResolvedValue([direct(), cloud()]);
    mockRows.set('d-direct', direct());
    mockPrisma.backupSchedule.findMany.mockResolvedValue([
      { id: 's1', deviceSelection: { mode: 'devices', deviceIds: ['d-cloud'] } },
    ]);

    const merged = await deviceMerge.merge('d-direct', ['d-cloud']);

    const ops = calls.map(([op]) => op);
    expect(ops[0]).toBe('device.updateMany');
    expect(calls[0][1]).toEqual({ where: { id: { in: ['d-cloud'] } }, data: { serial: null } });
    expect(ops).toEqual(expect.arrayContaining([
      'deviceEvent.updateMany', 'cloudAlarm.updateMany', 'execution.updateMany', 'configBackup.updateMany',
      'discoveredDevice.updateMany', 'topologyChange.updateMany', 'backupSchedule.update', 'alert.updateMany',
      'portNote.findMany', 'portNoteRevision.updateMany', 'configBaseline.updateMany', 'devicePingHour.deleteMany', 'deviceDay.deleteMany', 'serviceCheck.updateMany', 'checkEvent.updateMany',
    ]));
    expect(ops.indexOf('device.deleteMany')).toBeLessThan(ops.indexOf('device.update'));
    // Hourly ping rows fold into the target's before the sources' rows go.
    const fold = calls.find(([op]) => op === '$executeRaw')[1];
    expect(fold.sql).toMatch(/INSERT INTO "DevicePingHour"[\s\S]*ON CONFLICT/);
    expect(fold.values).toEqual(['d-direct', ['d-cloud']]);
    const saved = calls.find(([op, q]) => op === '$executeRaw' && /MonthlySummary/.test(q.sql))[1];
    expect(saved.values).toEqual(['d-cloud', 'd-direct', '%d-cloud%']);
    expect(ops.indexOf('$executeRaw')).toBeLessThan(ops.indexOf('devicePingHour.deleteMany'));
    expect(calls.find(([op]) => op === 'devicePingHour.deleteMany')[1]).toEqual({ where: { deviceId: { in: ['d-cloud'] } } });
    expect(calls.find(([op]) => op === 'backupSchedule.update')[1].data.deviceSelection.deviceIds).toEqual(['d-direct']);
    expect(calls.find(([op]) => op === 'device.update')[1].data.deviceGroups).toEqual({ connect: [{ id: 'g1' }] });
    expect(merged.serial).toBe('SG123');
    expect(mockMonitor.forget).toHaveBeenCalledWith('d-cloud');
    expect(mockMonitor.setAlwaysOn).toHaveBeenCalled();
  });

  it('re-points moved-client sightings, automation triggers and map positions', async () => {
    mockPrisma.device.findMany.mockResolvedValue([direct(), cloud()]);
    mockPrisma.backupSchedule.findMany.mockResolvedValue([]);
    mockRows.set('d-direct', direct());
    mockTxRows.automation = [
      { id: 'a1', elements: [{ id: 't', data: { triggerType: 'manual', config: { deviceIds: ['d-cloud'] } } }] },
      { id: 'a2', elements: [{ id: 't', data: { triggerType: 'manual', config: { deviceIds: ['other'] } } }] },
    ];
    mockTxRows.mapLayout = [{ scope: 'all', positions: { 'device:d-cloud': { x: 3, y: 4 } } }];
    mockTxRows.mapCloud = [{ id: 'c1', links: [{ node: 'device:d-cloud', label: null }] }];
    const triggers = require('../../src/services/automation/trigger.service');
    const invalidate = jest.spyOn(triggers, 'invalidate');
    try {
      await deviceMerge.merge('d-direct', ['d-cloud']);
    } finally {
      delete mockTxRows.automation;
      delete mockTxRows.mapLayout;
      delete mockTxRows.mapCloud;
    }
    const raw = calls.filter(([op]) => op === '$executeRaw').map(([, c]) => c);
    const gone = raw.find((c) => /"goneDetail"/.test(c.sql));
    expect(gone.values).toEqual(['d-direct', ['d-cloud']]);
    const autoUpdates = calls.filter(([op]) => op === 'automation.update').map(([, a]) => a);
    expect(autoUpdates).toHaveLength(1);
    expect(autoUpdates[0].where).toEqual({ id: 'a1' });
    expect(autoUpdates[0].data.elements[0].data.config.deviceIds).toEqual(['d-direct']);
    expect(calls.find(([op]) => op === 'mapLayout.update')[1])
      .toEqual({ where: { scope: 'all' }, data: { positions: { 'device:d-direct': { x: 3, y: 4 } } } });
    expect(calls.find(([op]) => op === 'mapCloud.update')[1])
      .toEqual({ where: { id: 'c1' }, data: { links: [{ node: 'device:d-direct', label: null }] } });
    expect(invalidate).toHaveBeenCalled();
  });

  it('takes the serial and MAC the cloud confirms, with no choice needed', async () => {
    const handAdded = direct({ serial: 'STUDIO', macAddress: 'cc:Cc:cc:Cc:Cc:Cc' });
    mockPrisma.device.findMany.mockResolvedValue([handAdded, cloud()]);
    mockPrisma.backupSchedule.findMany.mockResolvedValue([]);
    mockRows.set('d-direct', handAdded);
    mockIdentity.resolve.mockResolvedValueOnce({ serial: 'SG123', macAddress: 'aa:bb:cc:00:11:22', source: 'cloud', label: 'Central' });
    const merged = await deviceMerge.merge('d-direct', ['d-cloud']);
    expect(merged).toMatchObject({ serial: 'SG123', macAddress: 'aa:bb:cc:00:11:22', cloudIntegrationId: 'int-1' });
  });

  it('preview reports the established identity, or that a choice is needed', async () => {
    mockPrisma.device.findMany.mockResolvedValue([direct({ serial: 'STUDIO' }), cloud()]);
    mockIdentity.resolve.mockResolvedValueOnce({ serial: 'SG123', macAddress: null, source: 'device', label: 'the device' });
    await expect(deviceMerge.preview('d-direct', ['d-cloud'])).resolves
      .toMatchObject({ identity: { serial: 'SG123', source: 'device' }, serialConflict: true, needsChoice: false });
    await expect(deviceMerge.preview('d-direct', ['d-cloud'])).resolves
      .toMatchObject({ identity: null, needsChoice: true });
  });

  it('merges conflicting serials when identityFrom names the real one', async () => {
    const handAdded = direct({ serial: 'STUDIO' });
    mockPrisma.device.findMany.mockResolvedValue([handAdded, cloud()]);
    mockPrisma.backupSchedule.findMany.mockResolvedValue([]);
    mockRows.set('d-direct', handAdded);
    const merged = await deviceMerge.merge('d-direct', ['d-cloud'], { identityFrom: 'd-cloud' });
    expect(merged.serial).toBe('SG123');
    expect(calls[0][1].data).toEqual({ serial: null });
  });

  it('refuses different serials without identityFrom, and self-merges', async () => {
    mockPrisma.device.findMany.mockResolvedValue([cloud(), cloud({ id: 'b', serial: 'OTHER' })]);
    await expect(deviceMerge.merge('d-cloud', ['b'])).rejects.toThrow(MergeError);
    await expect(deviceMerge.merge('a', ['a'])).rejects.toThrow(/cannot also be merged/);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('cloud sync adoption', () => {
  const normalized = {
    serial: 'SG123', name: 'Central-name', type: 'switch', vendor: 'aruba', platform: 'aos-cx',
    model: '6200F', ipAddress: '10.0.0.2', macAddress: 'aa:bb:cc:00:11:22', status: 'online', metadata: {},
  };

  beforeEach(() => {
    mockPrisma.device.findUnique.mockResolvedValue(null);
    mockPrisma.device.update.mockImplementation(async ({ where, data }) => ({ id: where.id, ...data }));
    mockPrisma.device.create.mockImplementation(async ({ data }) => ({ id: 'new', ...data }));
  });

  it('adopts the single serial-less row with the same MAC, keeping its name', async () => {
    mockPrisma.device.findMany.mockResolvedValue([{ id: 'd-direct', macAddress: 'AA-BB-CC-00-11-22' }]);
    await expect(deviceService.upsertCloudDevice(normalized, 'int-1')).resolves.toBe('adopted');
    const { where, data } = mockPrisma.device.update.mock.calls[0][0];
    expect(where.id).toBe('d-direct');
    expect(data).toMatchObject({ serial: 'SG123', managementMode: 'cloud', cloudIntegrationId: 'int-1' });
    expect(data).not.toHaveProperty('name');
    expect(mockPrisma.device.create).not.toHaveBeenCalled();
  });

  it('creates a new row when the MAC match is ambiguous or absent', async () => {
    mockPrisma.device.findMany.mockResolvedValue([
      { id: 'a', macAddress: 'aa:bb:cc:00:11:22' }, { id: 'b', macAddress: 'aabb.cc00.1122' },
    ]);
    await expect(deviceService.upsertCloudDevice(normalized, 'int-1')).resolves.toBe('created');
    mockPrisma.device.findMany.mockResolvedValue([]);
    await expect(deviceService.upsertCloudDevice({ ...normalized, macAddress: null }, 'int-1')).resolves.toBe('created');
  });
});

describe('merge: port notes (Port Identity)', () => {
  const { foldNote } = require('../../src/services/ports/port-note-merge');

  afterEach(() => { delete mockTxRows.portNote; });

  it('moves a source note to the target, or folds it into the target note for the same port', async () => {
    mockPrisma.device.findMany.mockResolvedValue([direct(), cloud()]);
    mockRows.set('d-direct', direct());
    mockPrisma.backupSchedule.findMany.mockResolvedValue([]);
    mockTxRows.portNote = [
      { id: 'n-t', deviceId: 'd-direct', port: '1/1/1', label: 'Room 214', kind: 'auto', notes: null },
      { id: 'n-s1', deviceId: 'd-cloud', port: '1/1/1', label: 'Rm 214', owner: 'Finance', kind: 'static', notes: 'printer' },
      { id: 'n-s2', deviceId: 'd-cloud', port: '1/1/2', label: 'Desk 3', kind: 'auto' },
    ];
    calls.length = 0;

    await deviceMerge.merge('d-direct', ['d-cloud']);

    const updates = calls.filter(([op]) => op === 'portNote.update').map(([, a]) => a);
    expect(updates).toEqual(expect.arrayContaining([
      { where: { id: 'n-s2' }, data: { deviceId: 'd-direct' } },
      { where: { id: 'n-t' }, data: { owner: 'Finance', kind: 'static', notes: expect.stringContaining('label: Rm 214') } },
    ]));
    expect(calls.find(([op]) => op === 'portNoteRevision.updateMany')[1])
      .toEqual({ where: { deviceId: { in: ['d-cloud'] } }, data: { deviceId: 'd-direct' } });
  });

  it('foldNote fills empty fields and appends conflicts and notes under a merged-from line', () => {
    const data = foldNote(
      { label: 'A', location: null, kind: 'dynamic', notes: 'keep' },
      { label: 'B', location: 'Bldg 2', kind: 'static', notes: 'other' },
      'Sw-Old',
    );
    expect(data).toEqual({ location: 'Bldg 2', notes: 'keep\n\n[merged from Sw-Old]\nlabel: B\nkind: static\nother' });
    expect(foldNote({ label: 'A', kind: 'auto' }, { label: 'A', kind: 'auto' }, 'x')).toEqual({});
  });
});
