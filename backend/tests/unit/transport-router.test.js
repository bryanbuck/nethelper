const {
  resolveTransport, localPollAvailability, imagePollAvailability, sshClientReadsApplies, sshConfigBackupApplies,
} = require('../../src/utils/transport-router');
const { detectPlatform, detectVendor, isCxRestCapable, useSshTransport } = require('../../src/utils/device-platform');
const { TRANSPORT_MATRIX, PLATFORMS } = require('../../src/constants/vendors');

const direct = (fields) => ({ managementMode: 'direct', type: 'switch', ...fields });
const cloud = (fields) => ({ managementMode: 'cloud', type: 'switch', ...fields });

describe('utils/transport-router resolveTransport', () => {
  // Pinned expectations: a change here changes how NetHelper reaches real
  // devices, so it should be deliberate.
  test.each([
    // [label, device, config, test, poll]
    ['direct AOS-CX', direct({ vendor: 'aruba', platform: 'aos-cx' }), ['device-rest'], ['device-rest'], ['device-rest']],
    ['direct AOS-S', direct({ vendor: 'aruba', platform: 'aos-s' }), ['ssh'], ['ssh'], ['ssh']],
    ['direct Junos (NETCONF, SSH fallback)', direct({ vendor: 'juniper', platform: 'junos' }),
      ['device-rest', 'ssh'], ['device-rest', 'ssh'], ['device-rest', 'ssh']],
    ['direct IOS-XE', direct({ vendor: 'cisco', platform: 'ios-xe' }), ['ssh'], ['ssh'], ['ssh']],
    ['direct Meraki (no direct transport)', direct({ vendor: 'cisco', platform: 'meraki' }), [], [], []],
    ['unclassified switch', direct({ vendor: 'aruba', model: 'mystery' }), ['ssh'], ['device-rest'], ['ssh']],
    ['unclassified AP', direct({ type: 'access_point', vendor: 'aruba' }), ['ssh'], ['ssh'], ['ssh']],
    ['cloud AOS-CX keeps device REST first', cloud({ vendor: 'aruba', platform: 'aos-cx' }),
      ['device-rest', 'cloud'], ['device-rest', 'cloud'], ['device-rest', 'cloud']],
    ['cloud AOS-S never SSHes', cloud({ vendor: 'aruba', platform: 'aos-s' }), ['cloud'], ['cloud'], ['cloud']],
    ['cloud Mist switch (Junos)', cloud({ vendor: 'juniper', platform: 'junos' }),
      ['device-rest', 'cloud'], ['device-rest', 'cloud'], ['device-rest', 'cloud']],
    ['cloud Mist AP', cloud({ type: 'access_point', vendor: 'juniper', platform: null }), ['cloud'], ['cloud'], ['cloud']],
    ['cloud Central AP', cloud({ type: 'access_point', vendor: 'aruba' }), ['cloud'], ['cloud'], ['cloud']],
  ])('%s', (_label, device, config, testOp, poll) => {
    expect(resolveTransport(device, 'config')).toEqual(config);
    expect(resolveTransport(device, 'test')).toEqual(testOp);
    expect(resolveTransport(device, 'poll')).toEqual(poll);
  });

  test('rejects an unknown operation', () => {
    expect(() => resolveTransport(direct({}), 'reboot')).toThrow(/Unknown transport operation/);
  });

  test('returns a copy, not the matrix row', () => {
    const result = resolveTransport(direct({ vendor: 'aruba', platform: 'aos-s' }), 'config');
    result.push('cloud');
    expect(TRANSPORT_MATRIX['aruba/aos-s'].config).toEqual(['ssh']);
  });

  test('every platform has a matrix row under its vendor', () => {
    for (const [id, platform] of Object.entries(PLATFORMS)) {
      expect(TRANSPORT_MATRIX[`${platform.vendor}/${id}`]).toBeDefined();
    }
  });
});

describe('sshClientReads: the opt-in SSH client read of a cloud-managed switch', () => {
  const aosS = cloud({ vendor: 'aruba', platform: 'aos-s', ipAddress: '10.0.0.3' });
  const junos = cloud({ vendor: 'juniper', platform: 'junos', ipAddress: '10.0.0.5' });

  test('off by default: client reads go to the cloud only', () => {
    expect(resolveTransport(aosS, 'clients')).toEqual(['cloud']);
    expect(resolveTransport(junos, 'clients')).toEqual(['device-rest', 'cloud']);
  });

  test('on: client reads add SSH before the cloud, and nothing else changes', () => {
    const on = { ...aosS, sshClientReads: true };
    expect(resolveTransport(on, 'clients')).toEqual(['ssh', 'cloud']);
    expect(resolveTransport({ ...junos, sshClientReads: true }, 'clients')).toEqual(['device-rest', 'ssh', 'cloud']);
    for (const op of ['config', 'test', 'poll', 'topology']) expect(resolveTransport(on, op)).toEqual(['cloud']);
    expect(resolveTransport(on, 'live')).toEqual([]);
    // No IP: nothing to SSH to.
    expect(resolveTransport({ ...on, ipAddress: null }, 'clients')).toEqual(['cloud']);
  });

  test('applies to cloud-managed switches whose platform reads clients over SSH', () => {
    expect(sshClientReadsApplies(aosS)).toBe(true);
    expect(sshClientReadsApplies(junos)).toBe(true);
    expect(sshClientReadsApplies(cloud({ vendor: 'aruba', platform: 'aos-cx' }))).toBe(false);
    expect(sshClientReadsApplies(direct({ vendor: 'aruba', platform: 'aos-s' }))).toBe(false);
    expect(sshClientReadsApplies(cloud({ type: 'access_point', vendor: 'aruba' }))).toBe(false);
    expect(sshClientReadsApplies({ type: 'endpoint', managementMode: 'cloud', vendor: 'aruba', platform: 'aos-s' })).toBe(false);
  });
});

describe('sshConfigBackup: the opt-in SSH config backup of a cloud-managed switch', () => {
  const aosS = cloud({ vendor: 'aruba', platform: 'aos-s', ipAddress: '10.0.0.3' });
  const junos = cloud({ vendor: 'juniper', platform: 'junos', ipAddress: '10.0.0.5' });

  test('on: the config backup adds SSH before the cloud, and nothing else changes', () => {
    const on = { ...aosS, sshConfigBackup: true };
    expect(resolveTransport(on, 'config')).toEqual(['ssh', 'cloud']);
    expect(resolveTransport({ ...junos, sshConfigBackup: true }, 'config')).toEqual(['device-rest', 'ssh', 'cloud']);
    for (const op of ['test', 'poll', 'topology', 'clients']) expect(resolveTransport(on, op)).toEqual(['cloud']);
    expect(resolveTransport(on, 'live')).toEqual([]);
    // No IP: nothing to SSH to.
    expect(resolveTransport({ ...on, ipAddress: null }, 'config')).toEqual(['cloud']);
  });

  test('the two opt-ins are independent', () => {
    const clientsOnly = { ...aosS, sshClientReads: true };
    expect(resolveTransport(clientsOnly, 'config')).toEqual(['cloud']);
    const both = { ...aosS, sshClientReads: true, sshConfigBackup: true };
    expect(resolveTransport(both, 'config')).toEqual(['ssh', 'cloud']);
    expect(resolveTransport(both, 'clients')).toEqual(['ssh', 'cloud']);
  });

  test('AOS-CX under Central keeps device REST and never SSHes', () => {
    const cx = cloud({ vendor: 'aruba', platform: 'aos-cx', ipAddress: '10.0.0.4', sshConfigBackup: true });
    expect(resolveTransport(cx, 'config')).toEqual(['device-rest', 'cloud']);
  });

  test('applies to cloud-managed switches whose platform backs up over SSH', () => {
    expect(sshConfigBackupApplies(aosS)).toBe(true);
    expect(sshConfigBackupApplies(junos)).toBe(true);
    expect(sshConfigBackupApplies(cloud({ vendor: 'aruba', platform: 'aos-cx' }))).toBe(false);
    expect(sshConfigBackupApplies(direct({ vendor: 'aruba', platform: 'aos-s' }))).toBe(false);
    expect(sshConfigBackupApplies(cloud({ type: 'access_point', vendor: 'aruba' }))).toBe(false);
    expect(sshConfigBackupApplies({ type: 'endpoint', managementMode: 'cloud', vendor: 'aruba', platform: 'aos-s' })).toBe(false);
  });
});

describe('utils/device-platform', () => {
  test('the platform column wins over model heuristics', () => {
    expect(detectPlatform({ platform: 'aos-s', model: '6300M' })).toBe('aos-s');
  });

  test('ignores an invalid platform value', () => {
    expect(detectPlatform({ platform: 'bogus', model: '6300M' })).toBe('aos-cx');
  });

  test.each([
    ['6300M', 'aos-cx'],
    ['8360-32Y4C', 'aos-cx'],
    ['6400', 'aos-cx'],
    ['Aruba CX 6100', 'aos-cx'],
    ['2930F', 'aos-s'],
    ['5406R', 'aos-s'],
    ['3810M', 'aos-s'],
    ['AP-515', 'unknown'],
  ])('legacy Aruba model %s -> %s', (model, platform) => {
    expect(detectPlatform({ vendor: 'aruba', model })).toBe(platform);
  });

  test('uses the reported OS before the model', () => {
    expect(detectPlatform({ metadata: { operatingSystem: 'AOS-Switch' }, model: '6300M' })).toBe('aos-s');
  });

  test('never applies Aruba heuristics to another vendor', () => {
    expect(detectPlatform({ vendor: 'juniper', model: '6300' })).toBe('unknown');
  });

  test('detectVendor falls back to the platform vendor, then aruba', () => {
    expect(detectVendor({ vendor: 'cisco' })).toBe('cisco');
    expect(detectVendor({ platform: 'junos' })).toBe('juniper');
    expect(detectVendor({})).toBe('aruba');
  });

  test('only switches are CX REST capable', () => {
    expect(isCxRestCapable({ type: 'switch', platform: 'aos-cx' })).toBe(true);
    expect(isCxRestCapable({ type: 'gateway', platform: 'aos-cx' })).toBe(false);
  });

  test('useSshTransport', () => {
    expect(useSshTransport({ managementMode: 'cloud', type: 'switch', platform: 'aos-s' })).toBe(false);
    expect(useSshTransport({ type: 'switch', platform: 'aos-cx' })).toBe(false);
    expect(useSshTransport({ type: 'switch', vendor: 'aruba', model: 'mystery' })).toBe(false);
    expect(useSshTransport({ type: 'switch', platform: 'aos-s' })).toBe(true);
    expect(useSshTransport({ type: 'access_point', vendor: 'aruba' })).toBe(true);
  });
});

describe('resolveTransport live', () => {
  const cx = { type: 'switch', vendor: 'aruba', platform: 'aos-cx', ipAddress: '10.0.0.2' };

  test('AOS-CX reads live state over device REST, direct or cloud-managed', () => {
    expect(resolveTransport({ ...cx, managementMode: 'direct' }, 'live')).toEqual(['device-rest']);
    // Read-only local watch: the cloud plane is never a live source.
    expect(resolveTransport({ ...cx, managementMode: 'cloud' }, 'live')).toEqual(['device-rest']);
  });

  test('a cloud-managed device without an IP has no live transport', () => {
    expect(resolveTransport({ ...cx, managementMode: 'cloud', ipAddress: null }, 'live')).toEqual([]);
  });

  test('platforms without live state yet resolve to nothing', () => {
    for (const platform of ['aos-s', 'ios-xe']) {
      expect(resolveTransport({ type: 'switch', platform, ipAddress: '10.0.0.3' }, 'live')).toEqual([]);
    }
    expect(resolveTransport({ type: 'switch', vendor: 'juniper', platform: 'junos', ipAddress: '10.0.0.4' }, 'live')).toEqual([]);
  });
});

describe('localPollAvailability', () => {
  const ready = { ipAddress: '10.0.0.5', apiCredentialId: 'cred-1' };

  test.each([
    ['direct AOS-CX', direct({ vendor: 'aruba', platform: 'aos-cx', ...ready }), null],
    ['direct AOS-S over SSH', direct({ vendor: 'aruba', platform: 'aos-s', ...ready }), null],
    ['Mist switch over NETCONF', cloud({ vendor: 'juniper', platform: 'junos', ...ready }), null],
    ['Central AOS-CX over REST', cloud({ vendor: 'aruba', platform: 'aos-cx', ...ready }), null],
    ['Central AOS-S (never SSHed)', cloud({ vendor: 'aruba', platform: 'aos-s', ...ready }), 'cloud-only'],
    ['Mist AP', cloud({ type: 'access_point', vendor: 'juniper', platform: null, ...ready }), 'cloud-only'],
    ['direct Meraki', direct({ vendor: 'cisco', platform: 'meraki', ...ready }), 'no-transport'],
    ['no IP', direct({ vendor: 'aruba', platform: 'aos-cx', apiCredentialId: 'cred-1' }), 'no-ip'],
    ['no credential', direct({ vendor: 'aruba', platform: 'aos-cx', ipAddress: '10.0.0.5' }), 'no-credential'],
  ])('%s', (_label, device, reason) => {
    expect(localPollAvailability(device)).toEqual({ available: reason === null, reason });
  });
});

describe('imagePollAvailability', () => {
  const ready = { ipAddress: '10.0.0.5', apiCredentialId: 'cred-1' };

  test.each([
    ['direct AOS-CX', direct({ vendor: 'aruba', platform: 'aos-cx', ...ready }), null],
    ['Central AOS-CX over REST', cloud({ vendor: 'aruba', platform: 'aos-cx', ...ready }), null],
    ['AOS-CX without a credential', direct({ vendor: 'aruba', platform: 'aos-cx', ipAddress: '10.0.0.5' }), 'no-credential'],
    ['direct AOS-S over SSH', direct({ vendor: 'aruba', platform: 'aos-s', ...ready }), 'unsupported'],
    ['Mist switch over NETCONF', cloud({ vendor: 'juniper', platform: 'junos', ...ready }), 'unsupported'],
    ['Mist AP', cloud({ type: 'access_point', vendor: 'juniper', platform: null, ...ready }), 'unsupported'],
  ])('%s', (_label, device, reason) => {
    expect(imagePollAvailability(device)).toEqual({ available: reason === null, reason });
  });
});
