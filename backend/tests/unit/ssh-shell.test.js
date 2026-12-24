/**
 * driveShell against a fake interactive shell. The AOS-CX case reproduces the
 * 6200F (ML.10.16): the pty echoes typed input at once, but the CLI shows its
 * first prompt seconds later. Typing before that prompt used to shift every
 * output by one, so the "running config" came back as the `no page` echo.
 */
const { EventEmitter } = require('events');
const { driveShell, stripEcho } = require('../../src/services/ssh-device.service');

const TIMING = { settleMs: 20, nudgeMs: 1000 };

/**
 * A fake CLI. `respond(command)` returns its output; the prompt follows.
 * Input typed before `ready()` is echoed immediately but executed only after
 * the banner and first prompt, like the real switch.
 */
function fakeShell({ prompt = 'Sw-Access1# ', banner = '', respond }) {
  const stream = new EventEmitter();
  const pending = [];
  let ready = false;
  stream.written = [];
  const emit = (text) => stream.emit('data', Buffer.from(text));
  const run = (command) => {
    if (command === '') return emit(`\r\n${prompt}`);
    emit(`${command}\r\n${respond(command)}${prompt}`);
  };
  stream.write = (text) => {
    stream.written.push(text);
    const command = text.replace(/\n$/, '');
    if (ready) return setImmediate(() => run(command));
    emit(`${command}\r\n`); // local echo only
    pending.push(command);
  };
  stream.ready = () => {
    ready = true;
    emit(`${banner}${prompt}`);
    for (const command of pending.splice(0)) setImmediate(() => run(command));
  };
  return stream;
}

const CONFIG = 'Current configuration:\r\n!\r\nhostname Sw-Access1\r\n!\r\n';
const cxRespond = (command) => {
  if (command === 'no page') return '';
  if (command === 'show running-config') return CONFIG;
  return `% Unknown command\r\n`;
};

const drive = (stream, queue, timing = TIMING) =>
  new Promise((resolve, reject) => driveShell(stream, queue, (err, out) => (err ? reject(err) : resolve(out)), timing));

const QUEUE = [
  { label: '_paging', command: 'no page' },
  { label: 'config', command: 'show running-config' },
];

describe('driveShell', () => {
  test('waits for a slow first prompt instead of typing into the banner (AOS-CX)', async () => {
    const stream = fakeShell({ banner: 'Last login: 2026-10-16\r\n', respond: cxRespond });
    const result = drive(stream, QUEUE);
    // Nothing is typed before the prompt appears.
    await new Promise((r) => setTimeout(r, 50));
    expect(stream.written).toEqual([]);
    stream.ready();

    const out = await result;
    expect(out.config).toBe('Current configuration:\n!\nhostname Sw-Access1\n!');
    expect(out._paging).toBe('');
    expect(stream.written).toEqual(['no page\n', 'show running-config\n']);
  });

  test('a config line ending in # or > is not mistaken for the prompt', async () => {
    const tricky = 'banner motd ####\r\ninterface 1/1/1\r\n    description uplink->core>\r\n';
    const stream = fakeShell({ respond: (c) => (c === 'show running-config' ? tricky : '') });
    const result = drive(stream, QUEUE);
    stream.ready();
    const out = await result;
    expect(out.config).toBe('banner motd ####\ninterface 1/1/1\n    description uplink->core>');
  });

  test('a banner of # lines is not taken as the first prompt', async () => {
    const stream = fakeShell({ banner: '##########\r\n# Authorized use only #\r\n##########\r\n', respond: cxRespond });
    const result = drive(stream, QUEUE);
    stream.ready();
    const out = await result;
    expect(out.config).toContain('hostname Sw-Access1');
    expect(stream.written).toEqual(['no page\n', 'show running-config\n']);
  });

  test('answers "Press any key to continue" (AOS-S)', async () => {
    const stream = new EventEmitter();
    stream.written = [];
    stream.write = (text) => {
      stream.written.push(text);
      const command = text.replace(/\n$/, '');
      setImmediate(() => {
        if (stream.written.length === 1) return stream.emit('data', Buffer.from('\r\nHP-2930F# '));
        const body = command === 'show running-config' ? 'hostname "HP-2930F"\r\n' : '';
        stream.emit('data', Buffer.from(`${command}\r\n${body}HP-2930F# `));
      });
    };
    const result = drive(stream, QUEUE);
    stream.emit('data', Buffer.from('HPE Networking\r\nPress any key to continue'));
    const out = await result;
    expect(stream.written[0]).toBe('\n');
    expect(out.config).toBe('hostname "HP-2930F"');
  });

  test('nudges with a newline when no prompt appears', async () => {
    const stream = fakeShell({ respond: cxRespond });
    stream.write = jest.fn((text) => {
      if (text === '\n') setImmediate(() => stream.emit('data', Buffer.from('\r\nSw-Access1# ')));
      else setImmediate(() => stream.emit('data', Buffer.from(`${text.trim()}\r\n${cxRespond(text.trim())}Sw-Access1# `)));
    });
    const out = await drive(stream, QUEUE, { settleMs: 10, nudgeMs: 30 });
    expect(stream.write.mock.calls[0][0]).toBe('\n');
    expect(out.config).toContain('hostname Sw-Access1');
  });

  test('returns what it has when the stream closes early', async () => {
    const stream = new EventEmitter();
    stream.write = jest.fn();
    const result = drive(stream, QUEUE);
    stream.emit('close');
    await expect(result).resolves.toEqual({});
  });
});

describe('stripEcho', () => {
  test('drops the echoed command and the exact prompt line', () => {
    expect(stripEcho('show version\r\nAOS-CX ML.10.16\r\nSw-Access1# ', 'show version', 'Sw-Access1#'))
      .toBe('AOS-CX ML.10.16');
  });

  test('keeps a last output line that only looks like a prompt', () => {
    expect(stripEcho('cmd\nline ending in #\nSw-Access1#', 'cmd', 'Sw-Access1#')).toBe('line ending in #');
  });
});

describe('getRunningConfig', () => {
  const service = require('../../src/services/ssh-device.service');
  const creds = { username: 'u', password: 'p' };
  afterEach(() => jest.restoreAllMocks());

  test('drops the AOS-CX "Current configuration:" header', async () => {
    jest.spyOn(service, 'runCommands').mockResolvedValue({ config: 'Current configuration:\n!\nhostname Sw-Access1' });
    await expect(service.getRunningConfig({ ipAddress: '10.0.0.1', vendor: 'aruba', platform: 'aos-cx' }, creds))
      .resolves.toBe('!\nhostname Sw-Access1');
  });

  test('AOS-S: a wide terminal for the config read, and the "Running configuration:" header dropped', async () => {
    // Lab-Core (2930F, WC.16.11), 2026-12-12: at 80 columns the switch breaks
    // long lines onto a line indented by one space.
    const run = jest.spyOn(service, 'runCommands').mockResolvedValue({
      config: 'Running configuration:\n\n; JL258A Configuration Editor; Created on release #WC.16.11.0015\nhostname "Lab-Core"',
    });
    await expect(service.getRunningConfig({ ipAddress: '10.0.0.1', vendor: 'aruba', platform: 'aos-s' }, creds))
      .resolves.toBe('; JL258A Configuration Editor; Created on release #WC.16.11.0015\nhostname "Lab-Core"');
    expect(run).toHaveBeenCalledWith(expect.anything(), creds, [{ label: 'config', command: 'show running-config' }], { cols: 1000 });
  });

  test('other platforms keep the default terminal for the config read', async () => {
    const run = jest.spyOn(service, 'runCommands').mockResolvedValue({ config: 'hostname X' });
    await service.getRunningConfig({ ipAddress: '10.0.0.1', vendor: 'cisco', platform: 'ios-xe' }, creds).catch(() => {});
    expect(run.mock.calls[0][3]).toEqual({ cols: null });
  });

  test('the shell window: ssh2 default unless a width is asked for', () => {
    expect(service.shellWindow(null)).toEqual({ pty: true });
    expect(service.shellWindow(1000)).toEqual({ term: 'vt100', rows: 24, cols: 1000 });
  });

  test('leaves other platforms untouched', async () => {
    jest.spyOn(service, 'runCommands').mockResolvedValue({ config: 'Current configuration:\nhostname X' });
    await expect(service.getRunningConfig({ ipAddress: '10.0.0.1', vendor: 'juniper', platform: 'junos' }, creds))
      .resolves.toBe('Current configuration:\nhostname X');
  });

  test('refuses a CLI error instead of storing it as a config (AOS-S operator login)', async () => {
    // What a real 2930F answers an operator's `show running-config`.
    jest.spyOn(service, 'runCommands').mockResolvedValue({ config: 'Invalid input: running-config' });
    await expect(service.getRunningConfig({ ipAddress: '10.0.0.1', vendor: 'aruba', platform: 'aos-s' }, creds))
      .rejects.toMatchObject({ code: 'CONFIG_ACCESS_DENIED', message: expect.stringMatching(/operator login.*manager account/) });
  });

  test('keeps a config that merely mentions an error word', async () => {
    const config = 'hostname "sw"\nbanner motd "Error: unauthorized access prohibited"\nvlan 1\n   name "DEFAULT_VLAN"';
    jest.spyOn(service, 'runCommands').mockResolvedValue({ config });
    await expect(service.getRunningConfig({ ipAddress: '10.0.0.1', vendor: 'aruba', platform: 'aos-s' }, creds))
      .resolves.toBe(config);
  });
});

describe('AOS-S on real hardware (2930F, WC.16.11)', () => {
  const aosS = require('../../src/services/topology/parsers/aos-s');
  const { chunks } = require('../fixtures/aos-s-live/ssh-session.json');

  // Replays the captured session: everything up to the first typed command on
  // connect, then each command's chunks when that command is typed.
  function replayShell() {
    const stream = new EventEmitter();
    const turns = [[]];
    for (const chunk of chunks) {
      if (typeof chunk === 'string') turns[turns.length - 1].push(chunk);
      else turns.push([]);
    }
    let turn = 0;
    const play = (n) => setImmediate(() => {
      for (const text of turns[n] || []) stream.emit('data', Buffer.from(text));
    });
    stream.written = [];
    stream.write = (text) => {
      stream.written.push(text);
      if (text === '\n') return; // "press any key": the next screen is in the same turn
      turn += 1;
      play(turn);
    };
    stream.start = () => {
      // The banner and "Press any key" arrive first; the prompt after the key.
      const [banner, pressKey, ...rest] = turns[0];
      stream.emit('data', Buffer.from(banner));
      stream.emit('data', Buffer.from(pressKey));
      setImmediate(() => rest.forEach((text) => stream.emit('data', Buffer.from(text))));
    };
    return stream;
  }

  test('finds the operator prompt drawn with cursor moves and reads every command', async () => {
    const stream = replayShell();
    const result = drive(stream, [
      { label: '_paging', command: 'no page' },
      { label: 'version', command: 'show version' },
      { label: 'identity', command: 'show lldp info local-device' },
      { label: 'neighbors', command: 'show lldp info remote-device detail' },
    ]);
    stream.start();
    const out = await result;

    expect(stream.written).toEqual([
      '\n', 'no page\n', 'show version\n', 'show lldp info local-device\n', 'show lldp info remote-device detail\n',
    ]);
    expect(out._paging).toBe('');
    // The echo arrived as "show versi" + cursor move + "on": none of it is kept.
    expect(out.version.split('\n')[0]).toMatch(/^Image stamp:/);
    expect(out.version).toContain('WC.16.11.0015');
    expect(out.version).not.toMatch(/Lab-Core>|show versi/);
    // A cursor move after a line break (the screen scrolling) adds no blank line.
    expect(out.identity).toContain('Address: 203.0.113.10\n     Type: ipv4\n     Address: 203.0.113.14');
  });

  test('the LLDP parsers read the real output', async () => {
    const stream = replayShell();
    const result = drive(stream, [
      { label: '_paging', command: 'no page' },
      { label: 'version', command: 'show version' },
      { label: 'identity', command: 'show lldp info local-device' },
      { label: 'neighbors', command: 'show lldp info remote-device detail' },
    ]);
    stream.start();
    const out = await result;

    const neighbors = aosS.parseRemoteDetail(out.neighbors);
    expect(neighbors.map((n) => [n.localPort, n.sysName, n.portId])).toEqual([
      ['1', 'Sw-CoreA', '1/1/4'],
      ['2', 'Sw-CoreB', '1/1/4'],
      ['4', 'Lab-Edge2', '1/1/1'],
      ['5', 'JNEX-01', 'ge-0/0/11'],
    ]);
    // AOS-S prints MACs as 02aa00-0000a1 (not the manual's spaced form); matching uses .mac.
    expect(neighbors[0].mac).toBe('02:aa:00:00:00:a1');
    expect(aosS.parseLocalDevice(out.identity)).toEqual({ chassisId: '02:aa:00:00:00:01', sysName: 'Lab-Core' });
  });
});

describe('Cisco IOS on real hardware (3560E, IOS 15.0(1)SE2)', () => {
  const fs = require('fs');
  const path = require('path');
  const service = require('../../src/services/ssh-device.service');
  const { cleanIosConfig, parseShowVersion } = require('../../src/utils/ios-cli');
  const ios = require('../../src/services/topology/parsers/ios');
  const live = (name) => fs.readFileSync(path.join(__dirname, '../fixtures/ios-live', name), 'utf8');
  const device = { ipAddress: '10.0.0.1', vendor: 'cisco', platform: 'ios-xe' };
  const creds = { username: 'u', password: 'p' };
  afterEach(() => jest.restoreAllMocks());

  // Replay the recorded session: each {tx} is a point where the driver must
  // have typed that text before the following chunks arrive.
  test('drives the recorded session (echo one character per chunk)', async () => {
    const { chunks } = JSON.parse(live('ssh-session.json'));
    const stream = new EventEmitter();
    let at = 0;
    const feed = () => {
      while (at < chunks.length && typeof chunks[at] === 'string') stream.emit('data', Buffer.from(chunks[at++]));
    };
    stream.write = (text) => {
      expect(chunks[at]).toEqual({ tx: text });
      at++;
      setImmediate(feed);
    };
    const result = drive(stream, [
      { label: '_paging', command: 'terminal length 0' },
      { label: 'summary', command: 'show lldp neighbors' },
    ]);
    feed();
    const out = await result;
    expect(out._paging).toBe('');
    expect(ios.parseLldpSummary(out.summary)).toEqual([{ deviceId: 'sw-core1', localPort: 'Te0/1', portId: '1/1/25' }]);
  });

  test('config text is stable: header, change stamps and ntp clock-period are dropped', async () => {
    const raw = live('show-running-config-skeleton.txt').trim();
    const cleaned = cleanIosConfig(raw);
    expect(cleaned.split('\n')[0]).toBe('version 15.0');
    expect(cleaned).not.toMatch(/Building configuration|Current configuration|Last configuration change/);
    expect(cleaned).toMatch(/^hostname Switch1$/m);
    expect(cleaned.endsWith('end')).toBe(true);

    // A `write memory` and a clock adjustment change the output, not the config.
    const later = raw
      .replace('! Last configuration change at 19:07:04 CST Sun Feb 28 1993 by admin',
        '! Last configuration change at 08:00:00 CST Mon Mar 1 1993 by admin\n! NVRAM config last updated at 08:00:05 CST Mon Mar 1 1993 by admin')
      .replace('Current configuration : 9219 bytes', 'Current configuration : 9301 bytes')
      .replace('ntp server', 'ntp clock-period 36028811\nntp server');
    expect(cleanIosConfig(later)).toBe(cleaned);

    jest.spyOn(service, 'runCommands').mockResolvedValue({ config: raw });
    await expect(service.getRunningConfig(device, creds)).resolves.toBe(cleaned);
  });

  test('a login at the ">" prompt is told what to fix', async () => {
    const refused = "show running-config\n          ^\n% Invalid input detected at '^' marker.";
    jest.spyOn(service, 'runCommands').mockResolvedValue({ config: refused.split('\n').slice(1).join('\n') });
    await expect(service.getRunningConfig(device, creds))
      .rejects.toMatchObject({ code: 'CONFIG_ACCESS_DENIED', message: expect.stringMatching(/privilege 15.*enable secret/) });
    // The quoted line is the error, not IOS's "^" marker above it (seen on the 3560E).
    await expect(service.getRunningConfig(device, creds)).rejects.toThrow('("% Invalid input detected at \'^\' marker.")');
  });

  test('a partial config from a low-privilege login is refused, not stored', async () => {
    const partial = 'Building configuration...\n\nCurrent configuration : 55 bytes\n!\nboot-start-marker\nboot-end-marker\n!\nend';
    jest.spyOn(service, 'runCommands').mockResolvedValue({ config: partial });
    await expect(service.getRunningConfig(device, creds))
      .rejects.toMatchObject({ code: 'CONFIG_ACCESS_DENIED', message: expect.stringMatching(/only part of its configuration/) });
  });

  test('show version: version, model, serial, base MAC, hostname', () => {
    expect(parseShowVersion(live('show-version.txt'))).toEqual({
      version: '15.0(1)SE2', model: 'WS-C3560E-24PD-S', serial: 'FDO0000X11',
      mac: 'A8:B1:D4:00:11:00', hostname: 'Switch1', os: 'IOS',
    });
  });

  test('show version on IOS-XE (from the command reference)', () => {
    const xe = [
      'Cisco IOS XE Software, Version 16.12.04',
      'Cisco IOS Software [Gibraltar], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 16.12.4, RELEASE SOFTWARE (fc5)',
      'sw9300 uptime is 2 weeks, 1 day',
      'cisco C9300-24P (X86) processor with 1343703K/6147K bytes of memory.',
      'Processor board ID FCW0000X001',
      'Base Ethernet MAC Address          : 70:1f:53:00:11:00',
      'Model Number                       : C9300-24P',
      'System Serial Number               : FCW0000X001',
    ].join('\n');
    expect(parseShowVersion(xe)).toEqual({
      version: '16.12.04', model: 'C9300-24P', serial: 'FCW0000X001', mac: '70:1f:53:00:11:00', hostname: 'sw9300', os: 'IOS-XE',
    });
    expect(parseShowVersion('Software revision WC.16.11.0015').version).toBeNull();
  });

  test('neighbors: the LLDP summary is read in the same session and supplies the local port', async () => {
    const run = jest.spyOn(service, 'runCommands').mockResolvedValue({
      n0: '', n1: live('show-lldp-neighbors-detail.txt'), w1: live('show-lldp-neighbors.txt'),
    });
    const { neighbors } = await service.getNeighbors(device, creds);
    expect(run.mock.calls[0][2].map((c) => c.command)).toEqual([
      'show cdp neighbors detail', 'show lldp neighbors detail', 'show lldp neighbors',
      'show interfaces status', 'show interfaces trunk', 'show vlan brief', 'show ip interface brief',
      'show ip route 0.0.0.0', 'show ip cef 0.0.0.0/0', 'show ip default-gateway',
    ]);
    expect(neighbors).toEqual([expect.objectContaining({ localPort: 'Te0/1', sysName: 'sw-core1' })]);
  });

  test('neighbors: VLAN membership comes from the same session; a failed VLAN read keeps the neighbors', async () => {
    jest.spyOn(service, 'runCommands').mockResolvedValue({
      n0: '', n1: live('show-lldp-neighbors-detail.txt'), w1: live('show-lldp-neighbors.txt'),
      'vlan-status': live('show-interfaces-status.txt'),
      'vlan-trunk': 'Port        Mode             Encapsulation  Status        Native vlan\nTe0/1       on               802.1q         trunking      1\n\nPort        Vlans allowed on trunk\nTe0/1       1,10-11,50\n',
    });
    const { neighbors, vlans } = await service.getNeighbors(device, creds);
    expect(neighbors).toHaveLength(1);
    expect(Object.values(vlans.ports).find((p) => p.port === 'Te0/1')).toMatchObject({
      mode: 'trunk', untagged: 1, tagged: [10, 11, 50],
    });

    jest.spyOn(service, 'runCommands').mockResolvedValue({
      n0: '', n1: live('show-lldp-neighbors-detail.txt'), w1: live('show-lldp-neighbors.txt'),
      'vlan-status': "% Invalid input detected at '^' marker.",
    });
    const failed = await service.getNeighbors(device, creds);
    expect(failed.neighbors).toHaveLength(1);
    expect(failed.vlans).toBeNull();
    expect(failed.vlanError).toMatch(/did not answer/);
    expect(failed.wanError).toMatch(/did not answer/);
  });

  test('neighbors: the default route comes from the same session', async () => {
    jest.spyOn(service, 'runCommands').mockResolvedValue({
      n0: '', n1: live('show-lldp-neighbors-detail.txt'), w1: live('show-lldp-neighbors.txt'),
      'route-route': live('show-ip-route-default.txt'), 'route-cef': live('show-ip-cef-default.txt'), 'route-gateway': live('show-ip-default-gateway.txt'),
    });
    const { neighbors, wan, wanError } = await service.getNeighbors(device, creds);
    expect(neighbors).toHaveLength(1);
    expect(wan.routes).toEqual([{ vrf: 'default', nextHop: '10.0.0.1', interface: 'Vlan10' }]);
    expect(wanError).toBeUndefined();
  });
});

describe('enable (IOS user EXEC to privileged EXEC)', () => {
  // A fake IOS: '>' until `enable` is answered with the right secret.
  function iosShell({ secret = 'en4ble', hasSecret = true } = {}) {
    const stream = new EventEmitter();
    let prompt = 'Switch1>';
    let awaiting = false;
    let tries = 0;
    stream.written = [];
    const emit = (text) => setImmediate(() => stream.emit('data', Buffer.from(text)));
    stream.write = (text) => {
      stream.written.push(text);
      const line = text.replace(/\n$/, '');
      if (awaiting) {
        if (line === secret) { awaiting = false; prompt = 'Switch1#'; return emit(`\r\n${prompt}`); }
        if (++tries >= 3) { awaiting = false; return emit(`\r\n% Bad secrets\r\n\r\n${prompt}`); }
        return emit('\r\nPassword: ');
      }
      if (line === 'enable') {
        if (!hasSecret) return emit(`enable\r\n% No password set\r\n${prompt}`);
        awaiting = true;
        return emit('enable\r\nPassword: ');
      }
      if (line === 'show running-config' && prompt.endsWith('>')) {
        return emit(`${line}\r\n          ^\r\n% Invalid input detected at '^' marker.\r\n\r\n${prompt}`);
      }
      emit(`${line}\r\n${line === 'show running-config' ? 'hostname Switch1\r\n' : ''}${prompt}`);
    };
    stream.start = () => emit(`\r\n${prompt}`);
    return stream;
  }
  const IOS_QUEUE = [
    { label: '_paging', command: 'terminal length 0' },
    { label: 'config', command: 'show running-config' },
  ];
  const run = (stream, elevate) => {
    const result = drive(stream, IOS_QUEUE, { ...TIMING, elevate });
    stream.start();
    return result;
  };

  test('types enable and the secret, then runs at the "#" prompt', async () => {
    const stream = iosShell();
    await expect(run(stream, { command: 'enable', secret: 'en4ble' })).resolves.toEqual({ _paging: '', config: 'hostname Switch1' });
    expect(stream.written).toEqual(['enable\n', 'en4ble\n', 'terminal length 0\n', 'show running-config\n']);
  });

  test('a wrong secret fails once, without retrying it', async () => {
    const stream = iosShell();
    await expect(run(stream, { command: 'enable', secret: 'wrong' })).rejects.toMatchObject({ code: 'ENABLE_REFUSED' });
    expect(stream.written).toEqual(['enable\n', 'wrong\n']);
  });

  test('a switch with no enable secret set says so', async () => {
    const stream = iosShell({ hasSecret: false });
    await expect(run(stream, { command: 'enable', secret: 'x' }))
      .rejects.toMatchObject({ code: 'ENABLE_REFUSED', message: expect.stringContaining('% No password set') });
  });

  test('without a secret nothing is typed: the ">" login just runs', async () => {
    const stream = iosShell();
    const out = await run(stream, null);
    expect(stream.written).toEqual(['terminal length 0\n', 'show running-config\n']);
    expect(out.config).toMatch(/Invalid input detected/);
  });

  test('a login already at "#" is never elevated', async () => {
    const stream = fakeShell({ prompt: 'Switch1#', respond: () => '' });
    const result = drive(stream, IOS_QUEUE, { ...TIMING, elevate: { command: 'enable', secret: 'x' } });
    stream.ready();
    await result;
    expect(stream.written).toEqual(['terminal length 0\n', 'show running-config\n']);
  });
});
