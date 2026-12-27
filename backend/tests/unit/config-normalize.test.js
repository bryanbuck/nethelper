const { normalizeConfig } = require('../../src/utils/config-normalize');
const { unifiedDiff } = require('../../src/utils/config-diff');

const same = (a, b, format) => expect(normalizeConfig(a, format)).toBe(normalizeConfig(b, format));
const differs = (a, b, format) => expect(normalizeConfig(a, format)).not.toBe(normalizeConfig(b, format));

describe('normalizeConfig', () => {
  describe('AOS-CX text', () => {
    const cx = (version, body = 'hostname SW\ninterface 1/1/1\n    description Printer\n') => `!\n!Version ${version}\n!export-password: default\n${body}`;

    it('ignores the version line, in both spellings', () => {
      same(cx('AOS-CX FL.10.16.1006'), cx('AOS-CX FL.10.16.1060'), 'cli-text');
      same(cx('ArubaOS-CX FL.10.13.1010'), cx('AOS-CX FL.10.16.1006'), 'cli-text');
    });

    it('counts a default that a new version adds', () => {
      differs(cx('AOS-CX FL.10.15.1010'), cx('AOS-CX FL.10.16.1006', 'hostname SW\nnew-default enable\ninterface 1/1/1\n    description Printer\n'), 'cli-text');
    });

    it('counts a changed description and a moved indent', () => {
      const v = 'AOS-CX FL.10.16.1006';
      differs(cx(v), cx(v, 'hostname SW\ninterface 1/1/1\n    description Camera\n'), 'cli-text');
      differs(cx(v), cx(v, 'hostname SW\ninterface 1/1/1\ndescription Printer\n'), 'cli-text');
    });
  });

  describe('AOS-S text', () => {
    const header = (release, ver) => `; JL258A Configuration Editor; Created on release #${release}\n; Ver #14:${ver}\n`;
    const wide = `${header('WC.16.11.0015', '67.6f.f8:44')}hostname "SW"\npassword manager user-name "admin" sha1 "aaaabbbb"\nvlan 1\n   name "DEFAULT"\n   exit\n`;

    it('ignores the header and the "Running configuration:" line', () => {
      same(wide, `Running configuration:\n\n${wide.replace(header('WC.16.11.0015', '67.6f.f8:44'), header('WC.16.11.0020', '01.02.ff:45'))}`, 'cli-text');
    });

    it('joins lines broken at 80 columns, and keeps contexts apart', () => {
      same(wide, wide.replace('sha1 "aaaabbbb"', 'sha1\n "aaaabbbb"'), 'cli-text');
      expect(normalizeConfig(wide, 'cli-text')).toContain('vlan 1\n   name "DEFAULT"\n   exit\n');
    });

    it('leaves one-space lines of other platforms alone (IOS contexts)', () => {
      expect(normalizeConfig('interface Gi0/1\n switchport mode access\n', 'cli-text')).toBe('interface Gi0/1\n switchport mode access\n');
    });
  });

  it('ignores the version line of Junos and IOS, not other version statements', () => {
    same('set version 24.4R2.21\nset system host-name EX\n', 'set version 25.2R1.9\nset system host-name EX\n', 'junos-set');
    same('version 15.0\nhostname SW\n', 'version 15.2\nhostname SW\n', 'cli-text');
    differs('hostname SW\nip ssh version 1\n', 'hostname SW\nip ssh version 2\n', 'cli-text');
    differs('set snmp v3 version 1\n', 'set snmp v3 version 2\n', 'junos-set');
  });

  it('ignores line endings, trailing spaces and blank ends, not blank lines inside', () => {
    same('\n\nhostname SW \r\nvlan 1\r\n\r\n', 'hostname SW\nvlan 1', 'cli-text');
    differs('hostname SW\n\nvlan 1\n', 'hostname SW\nvlan 1\n', 'cli-text');
  });

  describe('JSON', () => {
    const json = (value) => JSON.stringify(value);

    it('ignores AOS-CX change counters at any depth, and key order', () => {
      same(
        json({ ACL: { 'A/ipv4': { cfg_version: 1, name: 'A' } }, Port: { 1: { aclv4_in_cfg_version: 5, mtu: 1500 } } }),
        json({ Port: { 1: { mtu: 1500, aclv4_in_cfg_version: 9 } }, ACL: { 'A/ipv4': { name: 'A', cfg_version: 2 } } }),
        'aoscx-json',
      );
    });

    it('ignores Mist times, and counts a changed setting', () => {
      same(json({ name: 'EX', modified_time: 1 }), json({ name: 'EX', modified_time: 2 }), 'mist-config-json');
      differs(json({ port_usages: { a: 1 }, modified_time: 1 }), json({ port_usages: { a: 2 }, modified_time: 1 }), 'mist-config-json');
    });

    it('counts array order, and leaves the times of other formats in', () => {
      differs(json({ servers: ['a', 'b'] }), json({ servers: ['b', 'a'] }), 'mist-config-json');
      differs(json({ modified_time: 1 }), json({ modified_time: 2 }), 'meraki-settings-json');
    });

    it('compares broken JSON as text', () => {
      expect(normalizeConfig('{"a": ', 'aoscx-json')).toBe('{"a":\n');
    });
  });

  it('returns an empty string for nothing', () => {
    expect(normalizeConfig(null, 'cli-text')).toBe('');
    expect(normalizeConfig('\n\n', 'cli-text')).toBe('');
  });
});

describe('unifiedDiff', () => {
  it('counts added and removed lines', () => {
    const diff = unifiedDiff('a', 'b', 'one\ntwo\nthree\n', 'one\n2\nthree\nfour\n');
    expect(diff).toMatchObject({ additions: 2, deletions: 1 });
    expect(diff.patch).toContain('-two\n+2\n');
  });

  it('counts lines that start with dashes or pluses themselves', () => {
    expect(unifiedDiff('a', 'b', 'x\n-----BEGIN CERTIFICATE-----\n', 'x\n++y\n')).toMatchObject({ additions: 1, deletions: 1 });
  });

  it('gives up when the time limit runs out', () => {
    const text = (seed) => Array.from({ length: 6000 }, (_, i) => `line ${(i * seed) % 7919} ${seed}`).join('\n');
    expect(unifiedDiff('a', 'b', text(3), text(5), { timeoutMs: 1 })).toBeNull();
  });
});
