/**
 * AOS-CX spanning tree per port (services/device-api/cx-stp.js), from a live
 * 6300F capture taken while Root Guard held 1/1/25.
 */
const { _note, ...live } = require('../fixtures/aos-cx-live/stp-instance-ports.json');
const { parseCxStp, stpByPort } = require('../../src/services/device-api/cx-stp');

describe('parseCxStp', () => {
  test('live: only the port Root Guard holds; down ports (Disabled) and forwarding ports are left out', () => {
    const ports = parseCxStp(live);
    expect([...ports.keys()]).toEqual(['1/1/25']);
    expect(ports.get('1/1/25')).toEqual({
      state: 'blocking', role: 'Alternate', inconsistent: ['Root Guard'], instances: ['mstp,0'],
    });
  });

  test('a healthy alternate port is blocking with no reason; reasons merge across instances', () => {
    const ports = stpByPort({
      'rpvst,10': {
        '1/1/2': { port_state: 'Blocking', port_role: 'Alternate', port_inconsistent: {} },
        '1/1/3': { port_state: 'Forwarding', port_role: 'Designated', port_inconsistent: { loop_guard: true } },
      },
      'rpvst,20': {
        '1/1/2': { port_state: 'Forwarding', port_role: 'Designated', port_inconsistent: {} },
        '1/1/3': { port_state: 'Discarding', port_role: 'Designated', port_inconsistent: { bpdu_guard: true, loop_guard: true } },
      },
    });
    expect(ports['1/1/2']).toEqual({ state: 'blocking', role: 'Alternate', inconsistent: [], instances: ['rpvst,10'] });
    expect(ports['1/1/3']).toEqual({ state: 'blocking', role: 'Designated', inconsistent: ['Loop Guard', 'BPDU Guard'], instances: ['rpvst,20'] });
  });

  test('nothing to go on gives an empty map', () => {
    expect(parseCxStp({}).size).toBe(0);
    expect(parseCxStp(undefined).size).toBe(0);
  });
});

describe('CXSwitchAPI.getPortState and spanning tree', () => {
  const CXSwitchAPI = require('../../src/services/device-api/cx-switch-api');
  const iface = { name: '1/1/25', type: 'system', link_state: 'up', user_config: { admin: 'up' } };

  function api(stpReply) {
    const a = new CXSwitchAPI({ name: 'sw', ipAddress: '10.0.0.2' }, { username: 'u', password: 'p' });
    a.makeAuthenticatedRequest = jest.fn(async (method, path) => {
      if (path.startsWith('/system/interfaces?')) return { '1/1/25': iface };
      if (path.includes('poe_interface')) return {};
      if (path.startsWith('/system/stp_instances?')) {
        if (stpReply instanceof Error) throw stpReply;
        return { 'mstp,0': '/rest/v10.10/system/stp_instances/mstp,0' };
      }
      return stpReply;
    });
    return a;
  }

  test('a row carries its STP state, or null when nothing holds it', async () => {
    const rows = await api(live['mstp,0'] ? { '1/1/25': live['mstp,0']['1/1/25'] } : {}).getPortState();
    expect(rows[0].stp).toMatchObject({ state: 'blocking', inconsistent: ['Root Guard'] });
  });

  test('a failed STP read leaves stp off the rows, so the caller keeps its last state', async () => {
    const rows = await api(Object.assign(new Error('500'), { status: 500 })).getPortState();
    expect(rows).toHaveLength(1);
    expect('stp' in rows[0]).toBe(false);
  });
});
