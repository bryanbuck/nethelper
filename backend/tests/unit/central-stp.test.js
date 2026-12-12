/**
 * Aruba Central spanning tree per port (ports/parsers/central-stp.js) and
 * the provider handing it to Port Identity without a call of its own.
 * Forwarding ports from the live 6300F/2930F captures; the blocked and held
 * forms are invented until a capture has them (0.9.2 lab session).
 */
const cx6300 = require('../fixtures/central-live/switch-6300f.json');
const aosS = require('../fixtures/central-live/switch-2930f.json');
const { parseCentralStp } = require('../../src/services/ports/parsers/central-stp');
const stpCache = require('../../src/services/ports/stp-cache');

const items = (f) => f.interfaces.items;

describe('parseCentralStp', () => {
  test('live 6300F: STP is read, and no port is held', () => {
    const ports = parseCentralStp(items(cx6300));
    expect(ports).toBeInstanceOf(Map);
    expect(ports.size).toBe(0);
  });

  test('live AOS-S: every STP field is null, which is not a read', () => {
    expect(parseCentralStp(items(aosS))).toBeNull();
  });

  test('a blocked port and a guard-held one', () => {
    const base = { type: 'System', stpInstanceType: 'mstp', stpInstanceId: 0 };
    const ports = parseCentralStp([
      { ...base, name: '1/1/1', stpPortState: 'Forwarding', stpPortRole: 'Designated', stpPortInconsistent: null },
      { ...base, name: '1/1/2', stpPortState: 'Blocking', stpPortRole: 'Alternate', stpPortInconsistent: null },
      { ...base, name: '1/1/3', stpPortState: 'Blocking', stpPortRole: 'Alternate', stpPortInconsistent: 'Root Guard' },
      { ...base, name: '1/1/4', stpPortState: 'Blocking', stpPortRole: 'Disabled', stpPortInconsistent: null },
    ]);
    expect(Object.fromEntries(ports)).toEqual({
      '1/1/2': { state: 'blocking', role: 'Alternate', inconsistent: [], instances: ['mstp,0'] },
      '1/1/3': { state: 'blocking', role: 'Alternate', inconsistent: ['Root Guard'], instances: ['mstp,0'] },
    });
  });
});

describe('Central listPortStp', () => {
  afterEach(() => stpCache.clear());

  test('getSwitchVlans keeps the STP it read; listPortStp answers from it with no call', async () => {
    const CentralProvider = require('../../src/services/cloud-providers/aruba-central.provider');
    const provider = new CentralProvider({
      id: 'int-1', name: 'Central', provider: 'aruba_central', baseUrl: 'https://central.example', credentials: { clientId: 'a', clientSecret: 'b' },
    });
    const blocked = items(cx6300).map((i) => (i.name === '1/1/1' ? { ...i, stpPortState: 'Blocking', stpPortRole: 'Alternate' } : i));
    provider.listAllMonitoringItems = jest.fn(async (endpoint) => (endpoint.endsWith('/interfaces') ? blocked : cx6300.vlans.items || []));

    expect(provider.supports('port-stp')).toBe(true);
    expect((await provider.listPortStp()).size).toBe(0); // nothing read since start
    await provider.getSwitchVlans('SN-1');
    const calls = provider.listAllMonitoringItems.mock.calls.length;
    const answer = await provider.listPortStp();
    expect(provider.listAllMonitoringItems.mock.calls.length).toBe(calls);
    expect([...answer.get('SN-1').ports.keys()]).toEqual(['1/1/1']);
  });
});

describe('stp-cache freshness', () => {
  afterEach(() => stpCache.clear());

  test('an answer older than two map intervals is not read, and is dropped', () => {
    const now = Date.parse('2026-12-11T12:00:00Z');
    const ports = new Map([['1/1/1', { state: 'blocking' }]]);
    stpCache.remember('i1', 'FRESH', ports, new Date(now - stpCache.maxAgeMs() + 60000));
    stpCache.remember('i1', 'STALE', ports, new Date(now - stpCache.maxAgeMs() - 60000));
    expect([...stpCache.forIntegration('i1', { now }).keys()]).toEqual(['FRESH']);
    expect(stpCache.lookup('i1', 'STALE')).toBeNull();
  });
});
