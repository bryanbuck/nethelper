/**
 * Spanning-tree readers per platform, against the lab captures of
 * 2026-12-10 (anonymised; tests/fixtures/*-live/stp*): a loop cable between
 * two ports of one switch (one end Backup/blocking), then a guard holding a
 * port.
 */
const fs = require('fs');
const path = require('path');
const { parseIosStp } = require('../../src/services/ports/parsers/ios-stp');
const { parseAosSStp } = require('../../src/services/ports/parsers/aos-s-stp');
const { parseJunosStp } = require('../../src/services/ports/parsers/junos-stp');
const { parseMistStp } = require('../../src/services/ports/parsers/mist-stp');
const { parseCentralStp } = require('../../src/services/ports/parsers/central-stp');
const { parseCxStp } = require('../../src/services/device-api/cx-stp');
const { parseNotification } = require('../../src/services/device-api/cx-live');
const { mergePort } = require('../../src/services/live/port-state');
const { parseIosClientTables } = require('../../src/services/ports/parsers/ios-clients');
const { parseAosSClientTables } = require('../../src/services/ports/parsers/aos-s-clients');
const { parseJunosClientTables } = require('../../src/services/ports/parsers/junos-clients');

const FIX = path.join(__dirname, '../fixtures');
const read = (...p) => fs.readFileSync(path.join(FIX, ...p), 'utf8');
const json = (...p) => JSON.parse(read(...p));
const plain = (map) => (map ? Object.fromEntries(map) : map);

describe('Cisco IOS (3560E)', () => {
  const ios = (state) => parseIosStp({
    stp: read('ios-live/stp', state, 'show-spanning-tree.txt'),
    stpInconsistent: read('ios-live/stp', state, 'inconsistentports.txt'),
    errDisabled: read('ios-live/stp', state, 'err-disabled.txt'),
  });

  test('a loop: the backup end is blocking, nothing held', () => {
    expect(plain(ios('loop-blocked'))).toEqual({
      'gi0/6': { state: 'blocking', role: 'Backup', inconsistent: [], instances: ['MST0'] },
    });
  });

  test('Loop Guard: BKN* touching the cost column, *LOOP_Inc, the inconsistent list', () => {
    expect(plain(ios('loop-guard-held'))).toEqual({
      'gi0/6': { state: 'blocking', role: 'Designated', inconsistent: ['Loop Guard'], instances: ['MST0'] },
    });
  });

  test('BPDU Guard err-disables the port: only the err-disabled list names it', () => {
    expect(plain(ios('bpdu-held'))).toEqual({
      'gi0/6': { state: 'blocking', role: null, inconsistent: ['BPDU Guard'], instances: [] },
    });
  });

  test('an err-disable that is not spanning tree is left out', () => {
    const out = parseIosStp({
      stp: 'MST0\n  Spanning tree enabled protocol mstp\n',
      errDisabled: 'Port      Name               Status       Reason               Err-disabled Vlans\nGi0/3     printer            err-disabled psecure-violation\n',
    });
    expect(plain(out)).toEqual({});
  });

  test('not read when the command errors', () => {
    expect(parseIosStp({ stp: "% Invalid input detected at '^' marker." })).toBeNull();
    expect(parseIosStp({})).toBeNull();
  });

  test('the client tables carry it', () => {
    const tables = parseIosClientTables({
      macs: 'Mac Address Table\n',
      stp: read('ios-live/stp/loop-blocked/show-spanning-tree.txt'),
    });
    expect(tables.stp.get('gi0/6').role).toBe('Backup');
    expect(parseIosClientTables({ macs: 'Mac Address Table\n' }).stp).toBeNull();
  });
});

describe('Aruba AOS-S (2930F)', () => {
  const aoss = (state) => parseAosSStp({ stp: read('aos-s-live/stp', state, 'show-spanning-tree-instance-ist.txt') });

  test('spanning tree off: read, nothing held', () => {
    expect(plain(aoss('stp-off'))).toEqual({});
  });

  test('a loop: the backup end is blocking', () => {
    expect(plain(aoss('loop-blocked'))).toEqual({
      6: { state: 'blocking', role: 'Backup', inconsistent: [], instances: ['ist'] },
    });
  });

  test('BPDU protection: state BpduError', () => {
    expect(plain(aoss('bpdu-held'))[6]).toEqual({ state: 'blocking', role: 'Backup', inconsistent: ['BPDU Guard'], instances: ['ist'] });
  });

  test('Loop Guard: the instance lists the port as loop inconsistent', () => {
    expect(plain(aoss('loop-guard-held'))[6]).toEqual({ state: 'blocking', role: 'Backup', inconsistent: ['Loop Guard'], instances: ['ist'] });
  });

  test('not read on a CLI error (e.g. RPVST, no IST)', () => {
    expect(parseAosSStp({ stp: 'Invalid input: ist' })).toBeNull();
  });

  test('the client tables carry it', () => {
    const stp = read('aos-s-live/stp/loop-blocked/show-spanning-tree-instance-ist.txt');
    expect(parseAosSClientTables({ macs: 'Status and Counters - Port Address Table\n', stp }).stp.get('6').role).toBe('Backup');
  });
});

describe('Junos (EX4000, NETCONF)', () => {
  const junos = (state) => parseJunosStp(read('junos-live/stp', state, 'get-stp-interface-information.xml'));

  test('a loop: the backup end is blocking', () => {
    expect(plain(junos('loop-blocked'))).toEqual({
      'ge-0/0/7': { state: 'blocking', role: 'Backup', inconsistent: [], instances: ['instance 0'] },
    });
  });

  test('BPDU protection: role "DIS (Bpdu-Incon)" is held, not a down port', () => {
    expect(plain(junos('bpdu-held'))).toEqual({
      'ge-0/0/6': { state: 'blocking', role: 'Disabled', inconsistent: ['BPDU Guard'], instances: ['instance 0'] },
    });
  });

  test('spanning tree off (rstp disable, or no rstp at all): read, nothing held', () => {
    // Not an rpc-error: <output>Spanning-tree is not enabled at global level.</output>
    // An empty map lets a guard-held port's stored state and alert clear.
    const off = junos('off');
    expect(off).toBeInstanceOf(Map);
    expect(off.size).toBe(0);
  });

  test('not read on an rpc-error or text', () => {
    expect(parseJunosStp('<rpc-reply><rpc-error><error-message>syntax error</error-message></rpc-error></rpc-reply>')).toBeNull();
    expect(parseJunosStp('error: syntax error')).toBeNull();
    expect(parseJunosStp(undefined)).toBeNull();
  });

  test('the client tables carry it', () => {
    const macs = '<rpc-reply><l2ng-l2ald-rtb-macdb></l2ng-l2ald-rtb-macdb></rpc-reply>';
    expect(parseJunosClientTables({ macs, stp: read('junos-live/stp/loop-blocked/get-stp-interface-information.xml') })
      .stp.get('ge-0/0/7').role).toBe('Backup');
    expect(parseJunosClientTables({ macs }).stp).toBeNull();
  });
});

describe('Juniper Mist (port stats search)', () => {
  const fixture = json('mist-live/stp-ports-search.json');
  const SWITCH = '02:00:5e:00:00:06';

  test('a loop: the backup end is blocking', () => {
    const bySwitch = parseMistStp(fixture['loop-blocked']);
    expect(plain(bySwitch.get(SWITCH))).toEqual({
      'ge-0/0/7': { state: 'blocking', role: 'Backup', inconsistent: [], instances: [] },
    });
  });

  test('BPDU protection: role "disabled-bpdu-inconsistent" is held', () => {
    const ports = bySwitchOf(fixture['bpdu-held']);
    expect(plain(ports)['ge-0/0/6']).toEqual({ state: 'blocking', role: 'Disabled', inconsistent: ['BPDU Guard'], instances: [] });
  });

  test('every listed switch gets a Map, empty when nothing is held', () => {
    const out = parseMistStp([{ mac: '02005e0000aa', port_id: 'ge-0/0/1', stp_state: 'forwarding', stp_role: 'designated' }]);
    expect(plain(out.get('02:00:5e:00:00:aa'))).toEqual({});
  });

  function bySwitchOf(rows) {
    return parseMistStp(rows).get(SWITCH);
  }
});

describe('Aruba Central (switch interfaces)', () => {
  test('a CX loop: the backup end is blocking', () => {
    const { items } = json('central-live/stp-interfaces-loop.json');
    expect(plain(parseCentralStp(items))['1/1/11']).toMatchObject({ state: 'blocking', role: 'Backup', inconsistent: [] });
    expect(parseCentralStp(items).size).toBe(1);
  });
});

describe('AOS-CX (6300F)', () => {
  test('REST: a loop, the backup end is blocking', () => {
    const { _note, ...byInstance } = json('aos-cx-live/stp-instance-ports-loop.json');
    expect(plain(parseCxStp(byInstance))).toEqual({
      '1/1/11': { state: 'blocking', role: 'Backup', inconsistent: [], instances: ['mstp,0'] },
    });
  });

  test('notification stream: partial updates follow BPDU Guard on and off', () => {
    const { _note, ...byInstance } = json('aos-cx-live/stp-instance-ports-loop.json');
    const context = { raw: JSON.parse(JSON.stringify(byInstance)) };
    let rows = {
      '1/1/10': { port: '1/1/10', stp: null },
      '1/1/11': { port: '1/1/11', stp: parseCxStp(byInstance).get('1/1/11') },
    };
    const seen = [];
    for (const message of json('aos-cx-live/stp-notifications.json').messages) {
      for (const update of parseNotification(message, null, context).updates) {
        rows = { ...rows, [update.port]: mergePort(rows[update.port], update) };
        seen.push([update.port, rows[update.port].stp && rows[update.port].stp.inconsistent.join() || rows[update.port].stp?.role || null]);
      }
    }
    expect(seen).toEqual([
      ['1/1/11', 'BPDU Guard'], // port_inconsistent { bpdu_guard: true }
      ['1/1/11', 'BPDU Guard'], // role Disabled: still held
      ['1/1/10', null], // the far end goes down: Disabled, not held
      ['1/1/10', null],
      ['1/1/11', null], // guard off, port still down
      ['1/1/10', 'Designated'], // link back: Designated, still blocking while it settles
      ['1/1/11', 'Designated'],
      ['1/1/11', 'Backup'],
      ['1/1/10', null], // port_state Forwarding: released
    ]);
  });

  test('without a context (the ack, or no STP read yet) STP resources are skipped', () => {
    const [message] = json('aos-cx-live/stp-notifications.json').messages;
    expect(parseNotification(message).updates).toEqual([]);
  });
});
