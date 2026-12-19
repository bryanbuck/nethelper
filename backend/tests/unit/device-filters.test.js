/**
 * The Devices list filters as a Prisma where (utils/device-filters.js):
 * several values per filter (any matches), filters ANDed, sentinels beside ids.
 */
const { deviceListWhere, filterValues, invalidValues } = require('../../src/utils/device-filters');
const { statusWhere } = require('../../src/utils/device-status');
const { FILTER_KEYS, LIST_FILTER_KEYS, TEXT_FILTER_KEYS } = require('../../src/constants/device-view');

const clauses = (filters) => deviceListWhere(filters).AND;

describe('filterValues', () => {
  test('reads a comma string, an array of them, or nothing', () => {
    expect(filterValues('offline, warning')).toEqual(['offline', 'warning']);
    expect(filterValues(['a,b', 'b', ' c '])).toEqual(['a', 'b', 'c']);
    expect(filterValues(undefined)).toEqual([]);
    expect(filterValues(7)).toEqual([]);
    expect(filterValues(',,')).toEqual([]);
  });

  test('at most 50 values', () => {
    expect(filterValues(Array.from({ length: 80 }, (_, i) => `v${i}`))).toHaveLength(50);
  });
});

test('every filter key is a list or a text filter', () => {
  expect([...LIST_FILTER_KEYS, ...TEXT_FILTER_KEYS].sort()).toEqual([...FILTER_KEYS].sort());
});

test('invalidValues checks fixed sets only', () => {
  expect(invalidValues('status', ['offline', 'bogus'])).toEqual(['bogus']);
  expect(invalidValues('platform', ['aos-cx', 'none', 'any'])).toEqual(['any']);
  expect(invalidValues('cloud', ['anything'])).toEqual([]);
});

describe('deviceListWhere', () => {
  test('no filters is an empty where', () => {
    expect(deviceListWhere({})).toEqual({});
  });

  test('one value is one clause; several are ORed; filters are ANDed', () => {
    expect(clauses({ status: 'offline' })).toEqual([statusWhere('offline')]);
    expect(clauses({ status: 'offline,warning', type: 'switch' })).toEqual([
      { OR: [statusWhere('offline'), statusWhere('warning')] },
      { type: { in: ['switch'] } },
    ]);
  });

  test('the class scope comes first and narrows', () => {
    expect(clauses({ class: 'network', vendor: 'aruba' })).toEqual([
      { type: { not: 'endpoint' } },
      { vendor: { in: ['aruba'] } },
    ]);
  });

  test('platform "none" finds rows with no platform (APs, unclassified)', () => {
    expect(clauses({ platform: 'none' })).toEqual([{ platform: null }]);
    expect(clauses({ platform: 'aos-cx,aos-s,none' })).toEqual([
      { OR: [{ platform: null }, { platform: { in: ['aos-cx', 'aos-s'] } }] },
    ]);
  });

  test('cloud: managed directly, any cloud (incl. the env-var fallback), or integrations', () => {
    expect(clauses({ cloud: 'none' })).toEqual([{ managementMode: 'direct' }]);
    expect(clauses({ cloud: 'any' })).toEqual([{ managementMode: 'cloud' }]);
    expect(clauses({ cloud: ['i1', 'i2'] })).toEqual([{ cloudIntegrationId: { in: ['i1', 'i2'] } }]);
    expect(clauses({ cloud: 'none,i1' })).toEqual([
      { OR: [{ managementMode: 'direct' }, { cloudIntegrationId: { in: ['i1'] } }] },
    ]);
  });

  test('connection matches the table\'s API status column', () => {
    expect(clauses({ connection: 'no-credential' })).toEqual([{ apiCredentialId: null }]);
    expect(clauses({ connection: 'untested' })).toEqual([{ apiCredentialId: { not: null }, apiLastTested: null }]);
    expect(clauses({ connection: 'connected' })).toEqual([
      { apiCredentialId: { not: null }, apiLastTested: { not: null }, apiTestStatus: 'success' },
    ]);
    const [failed] = clauses({ connection: 'failed' });
    expect(JSON.stringify(failed)).toContain('"apiTestStatus":null');
  });

  test('monitoring: ping off, always live', () => {
    expect(clauses({ monitoring: 'ping-off,live' })).toEqual([
      { OR: [{ pingEnabled: false }, { liveMonitoring: true }] },
    ]);
  });

  test('credential and group mix sentinels with ids', () => {
    expect(clauses({ credential: 'none,c1' })).toEqual([
      { OR: [{ apiCredentialId: null }, { apiCredentialId: { in: ['c1'] } }] },
    ]);
    expect(clauses({ credential: 'any' })).toEqual([{ apiCredentialId: { not: null } }]);
    expect(clauses({ group: 'none,g1,g2' })).toEqual([
      { OR: [{ deviceGroups: { none: {} } }, { deviceGroups: { some: { id: { in: ['g1', 'g2'] } } } }] },
    ]);
  });

  test('values outside a fixed set are ignored; a filter left empty adds nothing', () => {
    expect(deviceListWhere({ status: 'bogus', vendor: 'aruba,nokia' })).toEqual({ AND: [{ vendor: { in: ['aruba'] } }] });
  });

  test('location is one substring, commas included; search covers six fields', () => {
    expect(clauses({ location: 'Bldg 1, floor 2' })).toEqual([{ location: { contains: 'Bldg 1, floor 2', mode: 'insensitive' } }]);
    const [search] = clauses({ search: ' core ' });
    expect(search.OR.map((c) => Object.keys(c)[0])).toEqual(['name', 'serial', 'ipAddress', 'model', 'location', 'macAddress']);
    expect(search.OR[0].name.contains).toBe('core');
  });
});
