/**
 * The shared spanning-tree shape (services/ports/stp.js). Invented values.
 */
const {
  addStp, reasonFrom, reasonsFrom, guardHeld, toPlain, isBlockingState, mergePortSummaries,
} = require('../../src/services/ports/stp');

describe('addStp', () => {
  test('keeps blocked ports with a real role and guard-held ports; leaves out the rest', () => {
    const ports = new Map();
    addStp(ports, '1/1/1', { state: 'Forwarding', role: 'Designated' });
    addStp(ports, '1/1/2', { state: 'Blocking', role: 'Disabled' });
    addStp(ports, 'ge-0/0/3', { state: 'BLK', role: 'DIS' });
    addStp(ports, '1/1/4', { state: 'Discarding', role: 'Alternate', instance: 'mstp,0' });
    addStp(ports, '1/1/5', { state: 'Forwarding', role: 'Designated', reasons: ['Loop Guard'] });
    expect([...ports.keys()]).toEqual(['1/1/4', '1/1/5']);
    expect(ports.get('1/1/4')).toEqual({ state: 'blocking', role: 'Alternate', inconsistent: [], instances: ['mstp,0'] });
    expect(ports.get('1/1/5')).toEqual({ state: 'forwarding', role: null, inconsistent: ['Loop Guard'], instances: [] });
  });

  test('a port seen in several instances merges; a platform without roles gives role null', () => {
    const ports = new Map();
    addStp(ports, 'Gi0/2', { state: 'blocked', instance: 'MST0' });
    addStp(ports, 'Gi0/2', { state: 'blocked', reasons: ['Root Guard'], instance: 'MST1' });
    addStp(ports, 'Gi0/2', { state: 'blocked', reasons: ['Root Guard'], instance: 'MST1' });
    const [entry] = ports.values();
    expect(entry).toEqual({ state: 'blocking', role: null, inconsistent: ['Root Guard'], instances: ['MST0', 'MST1'] });
  });

  test('blocking words across platforms', () => {
    for (const s of ['Blocking', 'discarding', 'BLK', 'blocked']) expect(isBlockingState(s)).toBe(true);
    for (const s of ['Forwarding', 'FWD', 'learning', '', null]) expect(isBlockingState(s)).toBe(false);
  });
});

describe('reasons', () => {
  test('every wording of a known guard gives its label', () => {
    for (const r of ['root_guard', 'Root Guard', 'ROOT-GUARD', 'root guard inconsistent', 'RootGuard']) {
      expect(reasonFrom(r)).toBe('Root Guard');
    }
    expect(reasonFrom('bpdu_guard')).toBe('BPDU Guard');
    expect(reasonFrom('Type_Inconsistent')).toBe('Type Inconsistent');
    expect(reasonFrom('')).toBeNull();
  });

  test('flags, lists and single names; none-words are no reason', () => {
    expect(reasonsFrom({ root_guard: true, loop_guard: false })).toEqual(['Root Guard']);
    expect(reasonsFrom(['loop_guard', 'pvid_mismatch'])).toEqual(['Loop Guard', 'PVID mismatch']);
    expect(reasonsFrom('BPDU Guard')).toEqual(['BPDU Guard']);
    for (const v of [null, undefined, '', 'None', 'false', {}, []]) expect(reasonsFrom(v)).toEqual([]);
  });
});

test('guardHeld and toPlain', () => {
  expect(guardHeld({ inconsistent: ['Root Guard'] })).toBe(true);
  expect(guardHeld({ state: 'blocking', inconsistent: [] })).toBe(false);
  expect(guardHeld(null)).toBe(false);
  expect(toPlain(new Map([['1/1/1', { a: 1 }]]))).toEqual({ '1/1/1': { a: 1 } });
  expect(toPlain(null)).toBeNull();
});

describe('mergePortSummaries', () => {
  const held = { state: 'blocking', role: 'Alternate', inconsistent: [], instances: ['mstp,0'] };
  test('newest read wins per port; stp only from the newest STP read', () => {
    const merged = mergePortSummaries([
      { readAt: '2026-12-11T10:00:00Z', stpReadAt: '2026-12-11T10:00:00Z', portSummary: { 1: { macCount: 3 }, 2: { macCount: 1 } } },
      { readAt: '2026-12-11T09:00:00Z', stpReadAt: '2026-12-11T09:00:00Z', portSummary: { 1: { macCount: 9, stp: held }, 3: { stp: held } } },
      { readAt: '2026-12-11T11:00:00Z', stpReadAt: null, portSummary: { 2: { macCount: 2 } } },
    ]);
    expect(merged).toEqual({ 1: { macCount: 3 }, 2: { macCount: 2 }, 3: {} });
  });

  test('a source that read spanning tree last keeps its blocks', () => {
    const merged = mergePortSummaries([
      { readAt: '2026-12-11T11:00:00Z', stpReadAt: null, portSummary: { 1: { macCount: 1 } } },
      { readAt: '2026-12-11T10:00:00Z', stpReadAt: '2026-12-11T10:00:00Z', portSummary: { 1: { stp: held } } },
    ]);
    expect(merged[1]).toEqual({ macCount: 1, stp: held });
  });

  test('rows from before stpReadAt existed: newest read wins, stp included', () => {
    const merged = mergePortSummaries([
      { readAt: '2026-12-11T09:00:00Z', stpReadAt: null, portSummary: { 1: { stp: held } } },
      { readAt: '2026-12-11T10:00:00Z', stpReadAt: null, portSummary: { 2: { macCount: 1 } } },
    ]);
    expect(merged).toEqual({ 1: { stp: held }, 2: { macCount: 1 } });
  });
});
