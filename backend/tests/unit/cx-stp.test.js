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
