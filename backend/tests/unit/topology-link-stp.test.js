/**
 * Spanning tree on the Network Map's links (link-stp.js): which end STP
 * blocks, for which VLANs, through a LAG, and when it wasn't read.
 */
const {
  applyLinkStp, stpByDeviceFrom, instanceScope, blockedVlans,
} = require('../../src/services/topology/link-stp');

const device = (id, type = 'switch') => ({ id: `device:${id}`, kind: 'device', data: { deviceId: id, name: id, type } });
const link = (id, source, sourcePort, target, targetPort) => ({
  id, source: `device:${source}`, sourcePort, target: `device:${target}`, targetPort,
});
const blocking = (instances = ['mstp,0'], extra = {}) => ({
  state: 'blocking', role: 'Alternate', inconsistent: [], instances, ...extra,
});

describe('instance scope', () => {
  test.each([
    [null, 'all'], ['mstp,0', 'all'], ['MST0', 'all'], ['ist', 'all'], ['instance 0', 'all'],
    ['rpvst,10', 10], ['VLAN0020', 20], ['MST1', null], ['mstp,2', null], ['instance 3', null],
  ])('%s -> %s', (name, scope) => {
    expect(instanceScope(name)).toBe(scope);
  });

  test('a port blocked in several instances', () => {
    expect(blockedVlans({ instances: [] })).toBe('all');
    expect(blockedVlans({ instances: ['rpvst,20', 'rpvst,10'] })).toEqual([10, 20]);
    expect(blockedVlans({ instances: ['MST0', 'MST1'] })).toBe('all');
    expect(blockedVlans({ instances: ['MST1', 'rpvst,10'] })).toBeNull();
  });
});

describe('applyLinkStp', () => {
  function graph() {
    return {
      nodes: [device('a'), device('b'), device('c'), device('d')],
      edges: [
        link('ab', 'a', '1/1/1', 'b', '1/1/1'),
        link('bc', 'b', '1/1/2', 'c', 'Gi0/1'),
        link('ac', 'a', '1/1/49', 'c', 'Gi0/2'),
      ],
    };
  }

  test('marks the blocked end, with the VLANs it covers; other links stay null', () => {
    const g = graph();
    const stp = new Map([
      ['a', { readAt: '2026-12-11T10:00:00Z', ports: new Map() }],
      ['b', { readAt: '2026-12-11T10:00:00Z', ports: new Map() }],
      ['c', { readAt: '2026-12-11T09:30:00Z', ports: new Map([['gi0/2', blocking(['VLAN0010'])]]) }],
    ]);
    applyLinkStp(g, new Map(), stp);
    const [ab, bc, ac] = g.edges;
    expect(ab.stp).toBeNull();
    expect(bc.stp).toBeNull();
    expect(ac.stp.blocked).toEqual([{
      node: 'device:c', port: 'Gi0/2', role: 'Alternate', instances: ['VLAN0010'], inconsistent: [], vlans: [10],
    }]);
    expect(g.nodes[0].data.stp).toEqual({ readAt: '2026-12-11T10:00:00.000Z', unplaced: [] });
    // Never read: readAt null, so the map can say so.
    expect(g.nodes[3].data.stp).toEqual({ readAt: null, unplaced: [] });
  });

  test('a guard-held port counts as blocked whatever its state says', () => {
    const g = graph();
    const held = { state: 'forwarding', role: 'Designated', inconsistent: ['Root Guard'], instances: [] };
    applyLinkStp(g, new Map(), new Map([['b', { readAt: null, ports: new Map([['1/1/1', held]]) }]]));
    expect(g.edges[0].stp.blocked[0]).toMatchObject({ node: 'device:b', inconsistent: ['Root Guard'], vlans: 'all' });
  });

  test('a LAG member end takes the LAG state; an aggregate no link reaches is unplaced', () => {
    const g = graph();
    const snapshots = new Map([['device:a', { ports: { '1/1/49': { port: '1/1/49', lag: 'lag1' } } }]]);
    const ports = new Map([['lag1', blocking()], ['lag7', blocking()], ['1/1/5', blocking()]]);
    applyLinkStp(g, snapshots, new Map([['a', { readAt: null, ports }]]));
    expect(g.edges[2].stp.blocked[0]).toMatchObject({ node: 'device:a', port: '1/1/49', via: 'lag1', vlans: 'all' });
    // lag7 leads nowhere on the map; a plain port without a link isn't listed.
    expect(g.nodes[0].data.stp.unplaced).toEqual(['lag7']);
  });

  test('nothing to apply without STP input', () => {
    const g = graph();
    applyLinkStp(g, new Map(), null);
    expect(g.edges[0].stp).toBeUndefined();
    expect(g.nodes[0].data.stp).toBeUndefined();
  });
});

describe('stpByDeviceFrom', () => {
  test('merges sources oldest first and keeps the newest STP read time', () => {
    const rows = [
      {
        deviceId: 'a', readAt: new Date('2026-12-11T10:00:00Z'), stpReadAt: null,
        portSummary: { '1/1/1': { macCount: 2 } },
      },
      {
        deviceId: 'a', readAt: new Date('2026-12-11T09:00:00Z'), stpReadAt: new Date('2026-12-11T09:00:00Z'),
        portSummary: { '1/1/1': { stp: blocking() }, '1/1/2': { macCount: 1 } },
      },
    ];
    const out = stpByDeviceFrom(rows).get('a');
    expect(out.readAt).toEqual(new Date('2026-12-11T09:00:00Z'));
    expect([...out.ports.keys()]).toEqual(['1/1/1']);
  });

  test('a newer STP read that finds the port free clears an older source\'s block', () => {
    const rows = [
      {
        deviceId: 'a', readAt: new Date('2026-12-11T08:00:00Z'), stpReadAt: new Date('2026-12-11T08:00:00Z'),
        portSummary: { '1/1/49': { stp: blocking() } }, // an old cloud read
      },
      {
        deviceId: 'a', readAt: new Date('2026-12-11T10:00:00Z'), stpReadAt: new Date('2026-12-11T10:00:00Z'),
        portSummary: { '1/1/49': { macCount: 0 } }, // the switch's own read: forwarding now
      },
    ];
    const out = stpByDeviceFrom(rows).get('a');
    expect(out.readAt).toEqual(new Date('2026-12-11T10:00:00Z'));
    expect(out.ports.size).toBe(0);
  });
});
