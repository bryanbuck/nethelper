/**
 * The `port.expected-client` alert (services/ports/expected-alerts.js), with
 * Prisma and the alert service mocked.
 */
const mockPrisma = {
  portNote: { findMany: jest.fn() },
  alert: { findMany: jest.fn() },
  portClient: { findMany: jest.fn() },
  portReadState: { findMany: jest.fn() },
  device: { findMany: jest.fn() },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));
const mockAlerts = {
  raise: jest.fn(async () => null),
  clear: jest.fn(async () => null),
  clearPortsExcept: jest.fn(async () => 0),
  clearExcept: jest.fn(async () => 0),
};
jest.mock('../../src/services/alert.service', () => mockAlerts);
const mockWatched = { watchedByMac: jest.fn(async () => new Map()) };
jest.mock('../../src/services/watched-device.service', () => mockWatched);

const expectedAlerts = require('../../src/services/ports/expected-alerts');

const MAC = 'aa:bb:cc:00:00:01';
const OTHER = 'aa:bb:cc:00:00:02';
const NOTE = {
  deviceId: 'sw1', port: '1/1/5', portLabel: '1/1/5', label: 'Front desk', expectedMac: MAC,
};
const at = (iso) => new Date(iso);
const sighting = (over) => ({
  deviceId: 'sw1', port: '1/1/5', portLabel: '1/1/5', mac: MAC, state: 'present', hostname: null, lastSeen: at('2026-12-11T10:00:00Z'), goneAt: null, ...over,
});

/** Fill the tables: clientsOnPort is what the "other live clients" query returns. */
function tables({
  notes = [NOTE], open = [], sightings = [], clientsOnPort = [], summary = {},
} = {}) {
  mockPrisma.portNote.findMany.mockResolvedValue(notes);
  mockPrisma.alert.findMany.mockResolvedValue(open);
  mockPrisma.portClient.findMany.mockImplementation(async ({ where }) => (where.mac ? sightings : clientsOnPort));
  mockPrisma.portReadState.findMany.mockResolvedValue([{ deviceId: 'sw1', readAt: at('2026-12-11T10:00:00Z'), portSummary: summary }]);
  mockPrisma.device.findMany.mockResolvedValue([{ id: 'sw1', name: 'Sw-Lobby' }, { id: 'sw2', name: 'Sw-Office' }]);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockWatched.watchedByMac.mockResolvedValue(new Map());
});

describe('expected-alerts reconcile', () => {
  it('does nothing for switches without a pin or an open alert', async () => {
    tables({ notes: [] });
    expect(await expectedAlerts.reconcile(['sw1'])).toEqual({ missing: 0 });
    expect(mockPrisma.portClient.findMany).not.toHaveBeenCalled();
    expect(mockAlerts.clearPortsExcept).not.toHaveBeenCalled();
  });

  it('clears when the expected device is on its port', async () => {
    tables({ sightings: [sighting()] });
    expect(await expectedAlerts.reconcile(['sw1'])).toEqual({ missing: 0 });
    expect(mockAlerts.raise).not.toHaveBeenCalled();
    expect(mockAlerts.clearPortsExcept).toHaveBeenCalledWith('port.expected-client', 'sw1', []);
  });

  it('counts a quiet (unconfirmed) device as there', async () => {
    tables({ sightings: [sighting({ state: 'unconfirmed' })] });
    await expectedAlerts.reconcile(['sw1']);
    expect(mockAlerts.raise).not.toHaveBeenCalled();
  });

  it('says where a moved device is now', async () => {
    tables({
      sightings: [
        sighting({ state: 'gone', goneAt: at('2026-12-11T09:00:00Z') }),
        sighting({ deviceId: 'sw2', port: '7', portLabel: '7', hostname: 'printer-1' }),
      ],
    });
    await expectedAlerts.reconcile(['sw1']);
    expect(mockAlerts.raise).toHaveBeenCalledWith('port.expected-client', expect.objectContaining({
      subjectKey: 'sw1',
      deviceId: 'sw1',
      port: '1/1/5',
      title: 'printer-1 has moved off port 1/1/5 (Front desk) on Sw-Lobby',
      message: expect.stringContaining('is now on Sw-Office port 7'),
      data: expect.objectContaining({ case: 'moved', movedTo: { deviceId: 'sw2', port: '7' } }),
    }), { bump: false });
    expect(mockAlerts.clearPortsExcept).toHaveBeenCalledWith('port.expected-client', 'sw1', ['1/1/5']);
  });

  it('names the devices on the port instead', async () => {
    tables({
      sightings: [sighting({ state: 'gone', goneAt: at('2026-12-11T09:00:00Z') })],
      clientsOnPort: [{
        deviceId: 'sw1', port: '1/1/5', mac: OTHER, vendor: 'Raspberry Pi', hostname: null,
      }],
    });
    await expectedAlerts.reconcile(['sw1']);
    const [, payload] = mockAlerts.raise.mock.calls[0];
    expect(payload.data).toMatchObject({ case: 'replaced', instead: [OTHER] });
    expect(payload.message).toContain(`has Raspberry Pi (${OTHER}) instead of ${MAC}`);
    expect(payload.message).toContain('last seen there 2026-12-11T09:00:00.000Z');
  });

  it('says the link is down when nothing is on the port', async () => {
    tables({ summary: { '1/1/5': { label: '1/1/5', linkUp: false } } });
    await expectedAlerts.reconcile(['sw1']);
    const [, payload] = mockAlerts.raise.mock.calls[0];
    expect(payload.data.case).toBe('missing');
    expect(payload.title).toBe(`${MAC} missing from port 1/1/5 (Front desk) on Sw-Lobby`);
    expect(payload.message).toContain('The port\'s link is down.');
    expect(payload.message).toContain('hasn\'t been seen there');
  });

  it('uses a watched device\'s name', async () => {
    tables();
    mockWatched.watchedByMac.mockResolvedValue(new Map([[MAC, { id: 'w1', name: 'Lobby printer' }]]));
    await expectedAlerts.reconcile(['sw1']);
    expect(mockAlerts.raise.mock.calls[0][1].title).toMatch(/^Lobby printer missing/);
  });

  it('bumps an open alert when its case changes, not when it stays', async () => {
    const open = [{ deviceId: 'sw1', port: '1/1/5', data: { case: 'missing', expectedMac: MAC } }];
    tables({ open });
    await expectedAlerts.reconcile(['sw1']);
    expect(mockAlerts.raise.mock.calls[0][2]).toEqual({ bump: false });

    jest.clearAllMocks();
    tables({ open, sightings: [sighting({ deviceId: 'sw2', port: '7' })] });
    await expectedAlerts.reconcile(['sw1']);
    expect(mockAlerts.raise.mock.calls[0][2]).toEqual({ bump: true });
  });

  it('replaces an open alert about a device no longer pinned', async () => {
    tables({ open: [{ deviceId: 'sw1', port: '1/1/5', data: { case: 'missing', expectedMac: OTHER } }] });
    await expectedAlerts.reconcile(['sw1']);
    expect(mockAlerts.clear).toHaveBeenCalledWith('port.expected-client', { subjectKey: 'sw1', port: '1/1/5' });
    expect(mockAlerts.raise).toHaveBeenCalled();
  });

  it('clears the alert of a pin that was removed', async () => {
    tables({ notes: [], open: [{ deviceId: 'sw1', port: '1/1/5', data: { expectedMac: MAC } }] });
    await expectedAlerts.reconcile(['sw1']);
    expect(mockAlerts.clearPortsExcept).toHaveBeenCalledWith('port.expected-client', 'sw1', []);
  });

  describe('raise: false (a note changed)', () => {
    it('never raises, and keeps an open alert still about the pinned device', async () => {
      tables({ open: [{ deviceId: 'sw1', port: '1/1/5', data: { case: 'missing', expectedMac: MAC } }] });
      await expectedAlerts.reconcile(['sw1'], { raise: false });
      expect(mockAlerts.raise).not.toHaveBeenCalled();
      expect(mockAlerts.clearPortsExcept).toHaveBeenCalledWith('port.expected-client', 'sw1', ['1/1/5']);
    });

    it('clears an open alert about another device', async () => {
      tables({ open: [{ deviceId: 'sw1', port: '1/1/5', data: { case: 'missing', expectedMac: OTHER } }] });
      await expectedAlerts.reconcile(['sw1'], { raise: false });
      expect(mockAlerts.raise).not.toHaveBeenCalled();
      expect(mockAlerts.clearPortsExcept).toHaveBeenCalledWith('port.expected-client', 'sw1', []);
    });
  });

  it('never throws', async () => {
    mockPrisma.portNote.findMany.mockRejectedValue(new Error('db down'));
    mockPrisma.alert.findMany.mockResolvedValue([]);
    expect(await expectedAlerts.reconcile(['sw1'])).toBeNull();
  });

  it('clearAll resolves every open one', async () => {
    await expectedAlerts.clearAll();
    expect(mockAlerts.clearExcept).toHaveBeenCalledWith('port.expected-client', []);
  });
});
