const fs = require('fs');
const path = require('path');
const { scrubConfig } = require('../../src/utils/config-scrub');

// Spec-derived samples (vendor config guides), not captures: the live
// fixtures were anonymised and hold no secrets. Every value listed in
// SECRETS must be gone after scrubbing; every other line must be untouched.
const SECRETS = [
  'Ios$Secret9', '0822455D0A16', 'Cisco7Pass', 'PublicRO', 'PrivRW', 'TrapComm',
  'V3AuthPass', 'V3PrivPass', 'TacKey123', 'RadKey456', 'OspfKey', 'BgpPass', 'IsakmpKey',
  'NtpKey99', 'KeyString1',
  'AQBapCxCiphertextUser', 'AQBapRadiusKey', 'AQBapAuthPass', 'AQBapPrivPass', 'cxcommunity', 'AQBapTacacs',
  'PlainManager', 'aossCommunity', 'aossAuth', 'aossPriv', 'aossRadius', 'sha256hexvalue',
  '$6$rootHash$abc', '$9$radiusSecret', 'junosCommunity', '$9$authKeyValue', '$9$privKeyValue', '$9$bgpKey',
  'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC',
];

const IOS = `version 15.0
hostname Lab-Access
enable secret 9 $9$Ios$Secret9
enable password 7 0822455D0A16
username admin privilege 15 password 0 Cisco7Pass
snmp-server community PublicRO RO 10
snmp-server community PrivRW RW
snmp-server host 10.0.0.5 version 2c TrapComm
snmp-server group NETOPS v3 priv
snmp-server user nms NETOPS v3 auth sha V3AuthPass priv aes 128 V3PrivPass
tacacs-server key 7 TacKey123
radius server CORP
 address ipv4 10.0.0.9 auth-port 1812 acct-port 1813
 key RadKey456
interface Vlan10
 ip address 10.10.0.1 255.255.255.0
 ip ospf message-digest-key 1 md5 7 OspfKey
router bgp 65001
 neighbor 10.0.0.2 password 7 BgpPass
crypto isakmp key IsakmpKey address 203.0.113.9
ntp authentication-key 1 md5 NtpKey99 7
key chain RIP
 key 1
  key-string 7 KeyString1
line vty 0 4
 password 7 0822455D0A16
 transport input ssh
end`;

const AOS_CX = `hostname Lab-Core
user admin group administrators password ciphertext AQBapCxCiphertextUser
radius-server host 10.0.0.9 key ciphertext AQBapRadiusKey vrf mgmt
tacacs-server host 10.0.0.8 key ciphertext AQBapTacacs
snmp-server community cxcommunity
snmpv3 user nms auth sha auth-pass ciphertext AQBapAuthPass priv aes priv-pass ciphertext AQBapPrivPass
interface 1/1/1
    no shutdown
    vlan access 10`;

const AOS_S = `hostname "Lab-Edge"
password manager user-name "admin" plaintext "PlainManager"
password operator user-name "ops" sha256 "sha256hexvalue"
snmp-server community "aossCommunity" unrestricted
snmpv3 user "nms" auth sha "aossAuth" priv aes "aossPriv"
radius-server host 10.0.0.9 key "aossRadius"
vlan 10
   name "Users"
   untagged 1-12
   exit`;

const JUNOS = `set system host-name lab-ex
set system root-authentication encrypted-password "$6$rootHash$abc"
set system login password minimum-length 10
set system radius-server 10.0.0.9 secret "$9$radiusSecret"
set snmp community junosCommunity authorization read-only
set snmp v3 usm local-engine user nms authentication-sha authentication-key "$9$authKeyValue"
set snmp v3 usm local-engine user nms privacy-aes128 privacy-key "$9$privKeyValue"
set protocols bgp group ebgp authentication-key "$9$bgpKey"
set security pki local-certificate web "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\\n-----END PRIVATE KEY-----"
set interfaces ge-0/0/1 unit 0 family ethernet-switching vlan members users`;

const KEEP = [
  'version 15.0', 'hostname Lab-Access', 'snmp-server group NETOPS v3 priv', ' address ipv4 10.0.0.9 auth-port 1812 acct-port 1813',
  ' ip address 10.10.0.1 255.255.255.0', ' transport input ssh', 'interface 1/1/1', '    vlan access 10',
  'hostname "Lab-Edge"', '   untagged 1-12', 'set system host-name lab-ex', 'set system login password minimum-length 10',
  'set interfaces ge-0/0/1 unit 0 family ethernet-switching vlan members users',
];

describe('scrubConfig', () => {
  const saved = process.env.ENCRYPTION_KEY;
  afterAll(() => { process.env.ENCRYPTION_KEY = saved; });
  beforeEach(() => { process.env.ENCRYPTION_KEY = 'test-key-for-hmac-fingerprints-0123456789'; });

  test.each([
    ['ios-xe', 'cli-text', IOS],
    ['aos-cx', 'cli-text', AOS_CX],
    ['aos-s', 'cli-text', AOS_S],
    ['junos', 'junos-set', JUNOS],
  ])('%s: no known secret survives and other lines are untouched', (platform, format, text) => {
    const { content, redactions } = scrubConfig({ content: text, format, platform });
    for (const secret of SECRETS) expect(content).not.toContain(secret);
    expect(redactions).toBeGreaterThan(0);
    const before = text.split('\n');
    const after = content.split('\n');
    expect(after).toHaveLength(before.length);
    for (const line of KEEP.filter((l) => before.includes(l))) expect(after).toContain(line);
    expect(content).toMatch(/\[REDACTED hmac:[0-9a-f]{16}\]/);
  });

  test('keeps quotes and the statement around a fingerprint', () => {
    const { content } = scrubConfig({ content: AOS_S, format: 'cli-text', platform: 'aos-s' });
    expect(content).toMatch(/^password manager user-name "admin" plaintext "\[REDACTED hmac:[0-9a-f]{16}\]"$/m);
    const ios = scrubConfig({ content: IOS, format: 'cli-text', platform: 'ios-xe' }).content;
    expect(ios).toMatch(/^snmp-server community \[REDACTED hmac:[0-9a-f]{16}\] RO 10$/m);
    expect(ios).toMatch(/^snmp-server user nms NETOPS v3 auth sha \[REDACTED hmac:\w+\] priv aes 128 \[REDACTED hmac:\w+\]$/m);
  });

  test('AOS-S: a line the switch wrapped at 80 columns is joined, so its value is scrubbed', () => {
    // Shape from Lab-Core (2930F, WC.16.11) at 80 columns, 2026-12-12; values made up.
    const wrapped = [
      'include-credentials',
      'password manager user-name "admin" sha1',
      ' "0123456789abcdef0123456789abcdef01234567"',
      'ip prefix-list "LAB" seq 10 permit 10.15.20.0 255.255.255.0 ge 24',
      ' le 24',
      'vlan 10',
      '   name "Users"',
    ].join('\n');
    const { content, redactions } = scrubConfig({ content: wrapped, format: 'cli-text', platform: 'aos-s' });
    expect(content).not.toContain('0123456789abcdef0123456789abcdef01234567');
    expect(redactions).toBe(1);
    expect(content.split('\n')).toEqual([
      'include-credentials',
      expect.stringMatching(/^password manager user-name "admin" sha1 "\[REDACTED hmac:[0-9a-f]{16}\]"$/),
      'ip prefix-list "LAB" seq 10 permit 10.15.20.0 255.255.255.0 ge 24 le 24',
      'vlan 10',
      '   name "Users"',
    ]);
    // The same config read unwrapped scrubs to the same text.
    const unwrapped = wrapped.replace(/\n(?= \S)/g, '');
    expect(scrubConfig({ content: unwrapped, format: 'cli-text', platform: 'aos-s' }).content).toBe(content);
  });

  test('a changed secret changes its fingerprint; an unchanged one does not', () => {
    const a = scrubConfig({ content: 'snmp-server community One RO', format: 'cli-text', platform: 'ios-xe' }).content;
    const b = scrubConfig({ content: 'snmp-server community One RO', format: 'cli-text', platform: 'ios-xe' }).content;
    const c = scrubConfig({ content: 'snmp-server community Two RO', format: 'cli-text', platform: 'ios-xe' }).content;
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  test('Junos text (brace) format keeps the trailing semicolon', () => {
    const text = 'system {\n    root-authentication {\n        encrypted-password "$6$abc$def"; ## SECRET-DATA\n    }\n}';
    const { content } = scrubConfig({ content: text, format: 'cli-text', platform: 'junos' });
    expect(content).not.toContain('$6$abc$def');
    expect(content).toMatch(/encrypted-password "\[REDACTED hmac:[0-9a-f]{16}\]";/);
  });

  test('structured JSON: secret keys and crypt-style values are fingerprinted', () => {
    const json = JSON.stringify({
      System: { hostname: 'cx', users: { admin: { password: 'AQBapJsonPass' } } },
      radius: [{ address: '10.0.0.9', passkey: 'AQBapJsonRadius' }],
      junosish: { value: '$9$jsonValue' },
      snmp: { community: 'jsonCommunity', enabled: true },
    });
    const { content, redactions } = scrubConfig({ content: json, format: 'aoscx-json' });
    for (const s of ['AQBapJsonPass', 'AQBapJsonRadius', '$9$jsonValue', 'jsonCommunity']) expect(content).not.toContain(s);
    expect(JSON.parse(content).System.hostname).toBe('cx');
    expect(JSON.parse(content).snmp.enabled).toBe(true);
    expect(redactions).toBeGreaterThanOrEqual(3);
  });

  // The shape a 6200F (ML.10.16) returned on 2026-12-10, with made-up values:
  // the community string is a map key, and System lists it as a plain value.
  test('AOS-CX JSON: SNMP communities as values, lists and map keys', () => {
    const json = JSON.stringify({
      System: { snmp_communities: 'labCommunityA', snmp_trap_communities: ['labTrapB'] },
      SNMP_Community_ACL: { labCommunityA: { name: 'labCommunityA', type: 'ipv4', acl: 'snmp-acl' } },
      SNMP_Community_Attributes: { labCommunityA: { name: 'labCommunityA', view: 'readonly' } },
      Mist: { v2c_config: [{ community_name: 'mistCommC', authorization: 'read-only' }] },
    });
    const { content, redactions } = scrubConfig({ content: json, format: 'aoscx-json' });
    for (const s of ['labCommunityA', 'labTrapB', 'mistCommC']) expect(content).not.toContain(s);
    const out = JSON.parse(content);
    const [aclKey] = Object.keys(out.SNMP_Community_ACL);
    expect(aclKey).toMatch(/^\[REDACTED/);
    // The same community has the same fingerprint everywhere it appears.
    expect(Object.keys(out.SNMP_Community_Attributes)).toEqual([aclKey]);
    expect(out.System.snmp_communities).toBe(aclKey);
    expect(out.SNMP_Community_ACL[aclKey]).toEqual({ name: aclKey, type: 'ipv4', acl: 'snmp-acl' });
    expect(out.Mist.v2c_config[0].authorization).toBe('read-only');
    expect(redactions).toBe(7);
  });

  test('fails closed on a platform or format it has no rules for', () => {
    expect(() => scrubConfig({ content: 'x', format: 'cli-text', platform: 'meraki' })).toThrow(expect.objectContaining({ code: 'CONFIG_SCRUB_UNSUPPORTED' }));
    expect(() => scrubConfig({ content: 'x', format: 'cli-text' })).toThrow(expect.objectContaining({ code: 'CONFIG_SCRUB_UNSUPPORTED' }));
    expect(() => scrubConfig({ content: 'x', format: 'mystery' })).toThrow(expect.objectContaining({ code: 'CONFIG_SCRUB_UNSUPPORTED' }));
  });

  test('live captures pass through unchanged where they hold no secrets', () => {
    const ios = fs.readFileSync(path.join(__dirname, '../fixtures/ios-live/show-running-config-skeleton.txt'), 'utf8');
    const r = scrubConfig({ content: ios, format: 'cli-text', platform: 'ios-xe' });
    expect(r.content).toBe(ios);
    expect(r.redactions).toBe(0);
  });
});
