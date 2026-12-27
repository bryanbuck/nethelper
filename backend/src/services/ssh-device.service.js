const { Client } = require('ssh2');
const { detectPlatform } = require('../utils/device-platform');
const { rejectedMessage, enableRefusedMessage, incompleteMessage } = require('../utils/credential-errors');
const { debugLog, Services } = require('../utils/debug-logger');
const aosSTopology = require('./topology/parsers/aos-s');
const junosTopology = require('./topology/parsers/junos');
const iosTopology = require('./topology/parsers/ios');
const { parseIosVlans } = require('./topology/parsers/ios-vlans');
const { parseIosDefaultRoutes } = require('./topology/parsers/ios-routes');
const { cleanIosConfig } = require('../utils/ios-cli');
const deviceGate = require('../utils/device-gate');
const { normalizePortName } = require('./topology/neighbor');
const { makeWanSnapshot } = require('./topology/wan-snapshot');
const { assertJunosConfigReadable, assertIosConfigReadable, assertCliConfigReadable } = require('../utils/config-format');

const logger = debugLog.createLogger(Services.DEVICE);

/**
 * SSH Device Service
 *
 * Drives an interactive SSH shell against network devices that lack a usable
 * REST configuration API (legacy Aruba AOS-S switches, and any other CLI-only
 * gear). Modern AOS-CX switches are handled over REST elsewhere; this service
 * is the direct-management fallback for everything else.
 *
 * Network CLIs page long output and echo a prompt between commands, so a plain
 * `exec` channel is unreliable. We open a shell, disable paging, run each
 * command, and slice the output between prompts.
 */

// Per-platform command profiles. `paging` runs first to disable the pager so
// `config` returns in one shot. `config`/`version` are the data commands.
// `configHeader` (optional) matches a banner line the CLI prints before the
// config, which is dropped so the text can be pasted back.
// `cleanConfig` (optional) turns the raw output into stable config text.
// `neighbors` (optional) lists the LLDP/CDP commands and parsers behind
// getNeighbors() (`with` = a second command whose output the parser also
// takes); `identity` reads the device's own LLDP chassis id/name.
// `vlans` (optional) lists the commands read with them for the Network Map's
// VLAN overlay, and `parse` turns their outputs into a VLAN snapshot.
// `routes` (optional) lists the commands behind the default route, read in the
// same session (the map's way out).
// `clients` (optional) lists the Port Identity commands behind
// getClientTables(): the MAC table first, then ARP, interfaces, LAGs, PoE and
// DHCP snooping, all in one session (parsers in ports/parsers/).
// `elevate` (optional) is the command that raises a '>' login to '#', typed
// only when the credential carries an enable secret.
const PLATFORM_PROFILES = {
  'aos-s': {
    paging: 'no page',
    config: 'show running-config',
    // AOS-S breaks long config lines at the terminal width, continuing them on
    // a line indented by one space (a password hash, a prefix-list's `le`):
    // at ssh2's default 80 columns the backup is neither faithful nor
    // pasteable. The config read asks for a wide terminal; other reads keep
    // 80 columns, which their parsers were captured at (Lab-Core, 2026-12-12).
    configCols: 1000,
    // Printed before the config; not config, and not pasteable.
    configHeader: /^Running configuration:\s*$/,
    version: 'show version',
    neighbors: [{ command: 'show lldp info remote-device detail', parse: aosSTopology.parseRemoteDetail }],
    identity: { command: 'show lldp info local-device', parse: aosSTopology.parseLocalDevice },
    clients: [
      { label: 'macs', command: 'show mac-address' },
      { label: 'arp', command: 'show arp' },
      { label: 'status', command: 'show interfaces status' },
      { label: 'names', command: 'show name' },
      { label: 'trunks', command: 'show trunks' },
      { label: 'poe', command: 'show power-over-ethernet brief' },
      { label: 'dhcp', command: 'show dhcp-snooping binding' },
      // Spanning tree (MSTP): role and state per port, inconsistent lists.
      { label: 'stp', command: 'show spanning-tree instance ist' },
    ],
  },
  'aos-cx': {
    paging: 'no page',
    config: 'show running-config',
    version: 'show version',
    // Printed before the config; not config, and not pasteable.
    configHeader: /^Current configuration:\s*$/,
  },
  // Junos (Juniper EX/SRX/MX). `| display set` yields flat, diffable
  // set-statements rather than the nested brace format.
  junos: {
    paging: 'set cli screen-length 0',
    config: 'show configuration | display set',
    version: 'show version',
    neighbors: [{ command: 'show lldp neighbors', parse: junosTopology.parseLldpNeighborsCli }],
    identity: { command: 'show lldp local-information', parse: junosTopology.parseLocalInfoCli },
    // The NETCONF fallback: the same tables as XML, for the same parser.
    clients: [
      { label: 'macs', command: 'show ethernet-switching table | display xml' },
      { label: 'arp', command: 'show arp no-resolve | display xml' },
      { label: 'interfaces', command: 'show interfaces terse | display xml' },
      { label: 'descriptions', command: 'show interfaces descriptions | display xml' },
      { label: 'poe', command: 'show poe interface | display xml' },
      { label: 'dhcp', command: 'show dhcp-security binding | display xml' },
      { label: 'stp', command: 'show spanning-tree interface | display xml' },
    ],
  },
  // Cisco IOS and IOS-XE (Catalyst): one profile, the commands are the same
  // from IOS 12.2 to IOS-XE 17. CDP is on by default, LLDP often is not; read
  // both and keep whichever answers. Older IOS leaves the local port out of
  // the LLDP detail, so the summary table is read with it.
  'ios-xe': {
    paging: 'terminal length 0',
    config: 'show running-config',
    cleanConfig: cleanIosConfig,
    version: 'show version',
    elevate: 'enable',
    neighbors: [
      { command: 'show cdp neighbors detail', parse: iosTopology.parseCdpDetail },
      { command: 'show lldp neighbors detail', with: 'show lldp neighbors', parse: iosTopology.parseLldpDetail },
    ],
    vlans: {
      commands: [
        { label: 'status', command: 'show interfaces status' },
        { label: 'trunk', command: 'show interfaces trunk' },
        { label: 'vlans', command: 'show vlan brief' },
        { label: 'svis', command: 'show ip interface brief' },
      ],
      parse: parseIosVlans,
    },
    routes: {
      commands: [
        { label: 'route', command: 'show ip route 0.0.0.0' },
        { label: 'cef', command: 'show ip cef 0.0.0.0/0' },
        { label: 'gateway', command: 'show ip default-gateway' },
      ],
      parse: parseIosDefaultRoutes,
    },
    clients: [
      { label: 'macs', command: 'show mac address-table' },
      { label: 'arp', command: 'show ip arp' },
      { label: 'status', command: 'show interfaces status' },
      { label: 'descriptions', command: 'show interfaces description' },
      { label: 'etherchannel', command: 'show etherchannel summary' },
      { label: 'poe', command: 'show power inline' },
      { label: 'dhcp', command: 'show ip dhcp snooping binding' },
      // Spanning tree: roles/states, guard-held ports, BPDU Guard err-disables.
      { label: 'stp', command: 'show spanning-tree' },
      { label: 'stpInconsistent', command: 'show spanning-tree inconsistentports' },
      { label: 'errDisabled', command: 'show interfaces status err-disabled' },
    ],
  },
  // Generic IOS-like fallback (CLI gear we could not classify)
  generic: {
    paging: 'terminal length 0',
    config: 'show running-config',
    version: 'show version',
  },
};

// A prompt: the last line of output, ending in '#', '>' or '$' (hostname#,
// user@host>, ...). Only used to recognise the device's FIRST prompt; after
// that we wait for that exact prompt text.
const PROMPT_LINE_REGEX = /(?:^|[\r\n])([^\r\n]*[#>$])[ \t]*$/;
// AOS-S (and some others) hold the login banner until a key is pressed.
const PRESS_ANY_KEY_REGEX = /press any key/i;
// ANSI escape sequences some CLIs emit around prompts (cursor moves aside).
// eslint-disable-next-line no-control-regex
const ANSI_EXCEPT_CURSOR_REGEX = /\x1b\[[0-9;?]*[A-GI-Za-eg-z]/g;
// eslint-disable-next-line no-control-regex
const CURSOR_MOVES_REGEX = /(?:\x1b\[[0-9;]*[Hf])+/g;

/**
 * Terminal output as plain lines. AOS-S (2930F, WC.16.11) draws a VT100
 * screen: its prompt and command echo arrive between cursor moves
 * (ESC[24;1H), with no newline, and it wraps a long echo into pieces the
 * same way. A cursor move therefore starts a new line, unless the text is
 * already at the start of one: the switch also repositions after ordinary
 * line breaks at its 24-line screen boundary, and a newline there would
 * scatter blank lines through a config.
 */
function cleanTerminal(text) {
  return text
    .replace(ANSI_EXCEPT_CURSOR_REGEX, '')
    .replace(CURSOR_MOVES_REGEX, (m, offset, str) => {
      // A move at the very end only parks the cursor (e.g. after the prompt);
      // the caller cleans the whole buffer again when more text arrives.
      if (offset + m.length === str.length) return '';
      return offset > 0 && str[offset - 1] === '\n' ? '' : '\n';
    });
}

/**
 * Run commands over an open interactive shell, one at a time.
 *
 * Nothing is typed until the device shows its first prompt, and each command
 * is complete only when the output ends in that same prompt. Typing earlier
 * is what broke AOS-CX: its shell takes several seconds to present a prompt,
 * the pty echoes early input straight away, and the late login prompt was
 * then mistaken for the end of the paging command, so every output shifted
 * by one (the "config" came back as the `no page` echo).
 *
 * @param {Object} stream - shell stream (EventEmitter with write())
 * @param {Array<{label:string, command:string}>} queue
 * @param {Function} done - (err, outputs) called once, after the last prompt
 *   or when the stream closes
 * @param {Object} [timing] - settleMs: quiet time before the first prompt is
 *   trusted (a banner line of '#'s can look like one); nudgeMs: send one
 *   newline if no prompt has appeared by then
 * @param {{command:string, secret:string}} [timing.elevate] - when the first
 *   prompt ends in '>' (IOS user EXEC), type `command`, answer its
 *   "Password:" with `secret`, and carry on at the '#' prompt that follows.
 *   A refused secret ends the session with code ENABLE_REFUSED.
 */
function driveShell(stream, queue, done, { settleMs = 300, nudgeMs = 8000, elevate = null } = {}) {
  const outputs = {};
  let buffer = '';
  let prompt = null; // learned from the first prompt, without trailing space
  let index = -1;
  let finished = false;
  let keyPressed = false;
  let elevating = null; // 'command': elevate command typed; 'secret': secret typed
  let settleTimer = null;
  const nudgeTimer = setTimeout(() => {
    if (prompt === null && !finished) stream.write('\n');
  }, nudgeMs);

  const finish = (err) => {
    if (finished) return;
    finished = true;
    clearTimeout(settleTimer);
    clearTimeout(nudgeTimer);
    done(err, outputs);
  };

  const sendNext = () => {
    index++;
    buffer = '';
    if (index >= queue.length) return finish(null);
    stream.write(queue[index].command + '\n');
  };

  const endsWithPrompt = (text) => {
    const clean = cleanTerminal(text).replace(/\s+$/, '');
    return clean.endsWith(prompt) &&
      /[\r\n]/.test(clean.slice(0, clean.length - prompt.length));
  };

  stream.on('data', (data) => {
    if (finished) return;
    buffer += data.toString('utf8');

    if (prompt === null) {
      clearTimeout(settleTimer);
      const clean = cleanTerminal(buffer);
      if (!keyPressed && PRESS_ANY_KEY_REGEX.test(clean)) {
        keyPressed = true;
        buffer = '';
        stream.write('\n');
        return;
      }
      const match = clean.match(PROMPT_LINE_REGEX);
      if (!match) return;
      settleTimer = setTimeout(() => {
        if (finished) return;
        prompt = match[1].trim();
        clearTimeout(nudgeTimer);
        if (elevate?.secret && prompt.endsWith('>')) {
          elevating = 'command';
          buffer = '';
          stream.write(elevate.command + '\n');
          return;
        }
        sendNext();
      }, settleMs);
      return;
    }

    if (elevating) {
      const clean = cleanTerminal(buffer);
      const refused = (detail) => {
        const error = new Error(enableRefusedMessage(detail));
        error.code = 'ENABLE_REFUSED';
        finish(error);
      };
      if (/password:\s*$/i.test(clean)) {
        // Asked again after our answer: the secret was wrong.
        if (elevating === 'secret') return refused(null);
        elevating = 'secret';
        buffer = '';
        stream.write(elevate.secret + '\n');
        return;
      }
      const match = clean.match(PROMPT_LINE_REGEX);
      if (!match) return;
      const next = match[1].trim();
      if (!next.endsWith('#')) {
        // Back at '>': "% No password set", "% Access denied", "% Bad secrets".
        return refused(clean.split('\n').map((l) => l.trim()).find((l) => l.startsWith('%')) || null);
      }
      prompt = next;
      elevating = null;
      sendNext();
      return;
    }

    if (endsWithPrompt(buffer)) {
      const current = queue[index];
      outputs[current.label] = stripEcho(cleanTerminal(buffer), current.command, prompt);
      sendNext();
    }
  });

  stream.on('close', () => finish(null));
}

/**
 * Remove the echoed command line and the trailing prompt line from raw
 * shell output, leaving just the command result.
 */
function stripEcho(raw, command, prompt = null) {
  const lines = raw.replace(/\r\n/g, '\n').replace(/\r/g, '').split('\n');
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  // Drop the echoed command: one line, or (AOS-S) the pieces it was wrapped into.
  if (lines.length && lines[0].includes(command)) {
    lines.shift();
  } else {
    const target = command.replace(/\s+/g, '');
    let echoed = '';
    let count = 0;
    while (count < lines.length && echoed.length < target.length) {
      const next = echoed + lines[count].replace(/\s+/g, '');
      if (!target.startsWith(next)) break;
      echoed = next;
      count++;
    }
    if (echoed === target && target) lines.splice(0, count);
  }
  // Drop the trailing prompt line.
  const last = lines.length ? lines[lines.length - 1].trim() : '';
  if (prompt ? last === prompt : /[#>$]$/.test(last)) lines.pop();
  return lines.join('\n').trim();
}

class SshDeviceService {
  constructor() {
    this.connectTimeout = parseInt(process.env.SSH_CONNECT_TIMEOUT) || 15000;
    this.commandTimeout = parseInt(process.env.SSH_COMMAND_TIMEOUT) || 45000;
    this.port = parseInt(process.env.SSH_PORT) || 22;
  }

  /**
   * Resolve the command profile for a device. Prefers an explicit
   * metadata.sshProfile, then uses shared platform detection, defaulting to
   * aos-s (the common direct-managed case here).
   */
  resolveProfile(device) {
    const explicit = device?.metadata?.sshProfile;
    if (explicit && PLATFORM_PROFILES[explicit]) return PLATFORM_PROFILES[explicit];

    const family = detectPlatform(device);
    return PLATFORM_PROFILES[family] || PLATFORM_PROFILES['aos-s'];
  }

  /**
   * Open a shell, run the given commands in order, and return their combined
   * stripped outputs keyed by the labels provided.
   *
   * @param {Object} device - Device row (needs ipAddress, model/metadata)
   * @param {Object} credentials - Decrypted { username, password }
   * @param {Array<{label:string, command:string}>} commands
   * @returns {Promise<Object>} map of label -> command output text
   */
  runCommands(device, credentials, commands, { cols = null } = {}) {
    // One of the device's few session slots (utils/device-gate.js).
    return deviceGate.run(device, () => this.openAndRun(device, credentials, commands, { cols }));
  }

  /** The pty window for a session: ssh2's default (80x24) unless a width is asked for. */
  shellWindow(cols) {
    return cols ? { term: 'vt100', rows: 24, cols } : { pty: true };
  }

  openAndRun(device, credentials, commands, { cols = null } = {}) {
    return new Promise((resolve, reject) => {
      if (!device?.ipAddress) {
        return reject(new Error(`Device ${device?.name || '(unknown)'} has no IP address configured`));
      }
      if (!credentials?.username || !credentials?.password) {
        return reject(new Error(incompleteMessage('SSH')));
      }

      const conn = new Client();
      let settled = false;
      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        try { conn.end(); } catch (e) { /* already closed */ }
        if (err) reject(err); else resolve(result);
      };

      const overallTimer = setTimeout(
        () => finish(new Error(`SSH command timeout after ${this.commandTimeout}ms`)),
        this.commandTimeout
      );

      conn.on('ready', () => {
        conn.shell(this.shellWindow(cols), (err, stream) => {
          if (err) {
            clearTimeout(overallTimer);
            return finish(new Error(`Failed to open SSH shell: ${err.message}`));
          }

          const profile = this.resolveProfile(device);
          // Disable paging first, then each requested command.
          const queue = [
            { label: '_paging', command: profile.paging },
            ...commands,
          ];

          driveShell(stream, queue, (shellErr, outputs) => {
            clearTimeout(overallTimer);
            delete outputs._paging;
            finish(shellErr, outputs);
          }, {
            elevate: profile.elevate && credentials.enableSecret
              ? { command: profile.elevate, secret: credentials.enableSecret }
              : null,
          });

          stream.stderr.on('data', (data) => {
            logger.debug(`SSH stderr from ${device.name}: ${data.toString('utf8').trim()}`);
          });
        });
      });

      conn.on('error', (err) => {
        clearTimeout(overallTimer);
        finish(new Error(err.level === 'client-authentication'
          ? rejectedMessage('SSH connection failed: the device', err.message)
          : `SSH connection failed: ${err.message}`));
      });

      conn.connect({
        host: device.ipAddress,
        port: this.port,
        username: credentials.username,
        password: credentials.password,
        readyTimeout: this.connectTimeout,
        // Network gear frequently offers only legacy KEX/host-key/cipher algorithms.
        algorithms: {
          kex: [
            'ecdh-sha2-nistp256', 'ecdh-sha2-nistp384', 'ecdh-sha2-nistp521',
            'diffie-hellman-group14-sha256', 'diffie-hellman-group14-sha1',
            'diffie-hellman-group1-sha1', 'diffie-hellman-group-exchange-sha256',
          ],
          serverHostKey: ['ssh-rsa', 'ssh-ed25519', 'ecdsa-sha2-nistp256', 'rsa-sha2-256', 'rsa-sha2-512'],
          cipher: [
            'aes128-ctr', 'aes192-ctr', 'aes256-ctr',
            'aes128-cbc', 'aes256-cbc', '3des-cbc',
          ],
        },
      });
    });
  }

  /**
   * Pull the running configuration as text.
   */
  async getRunningConfig(device, credentials) {
    const profile = this.resolveProfile(device);
    const outputs = await this.runCommands(device, credentials, [
      { label: 'config', command: profile.config },
    ], { cols: profile.configCols || null });
    let config = outputs.config;
    if (config && profile.configHeader) {
      const lines = config.split('\n');
      if (profile.configHeader.test(lines[0])) config = lines.slice(1).join('\n').trim();
    }
    // An error-only answer is refused before cleaning, which would keep it.
    assertCliConfigReadable(config || '', detectPlatform(device));
    if (config && profile.cleanConfig) config = profile.cleanConfig(config);
    if (!config || config.length === 0) {
      throw new Error('SSH returned an empty running configuration');
    }
    if (profile === PLATFORM_PROFILES.junos) assertJunosConfigReadable(config);
    if (profile === PLATFORM_PROFILES['ios-xe']) assertIosConfigReadable(config);
    return config;
  }

  /**
   * LLDP/CDP neighbors over the CLI, plus the device's own LLDP identity, VLAN
   * membership and default route when the profile can read them. One SSH session
   * for all of it. A failed VLAN read is `vlanError`, a failed route read
   * `wanError`; the neighbors still count.
   * @returns {Promise<{neighbors: Object[], identity: {chassisId, sysName}, vlans: Object|null, vlanError?: string, wan?: Object|null, wanError?: string}>}
   */
  async getNeighbors(device, credentials) {
    const profile = this.resolveProfile(device);
    if (!profile.neighbors) {
      throw new Error('No neighbor commands for this CLI platform');
    }
    const commands = profile.neighbors.flatMap((n, i) => [
      { label: `n${i}`, command: n.command },
      ...(n.with ? [{ label: `w${i}`, command: n.with }] : []),
    ]);
    if (profile.identity) commands.push({ label: 'identity', command: profile.identity.command });
    for (const { label, command } of profile.vlans?.commands || []) commands.push({ label: `vlan-${label}`, command });
    for (const { label, command } of profile.routes?.commands || []) commands.push({ label: `route-${label}`, command });
    const outputs = await this.runCommands(device, credentials, commands);

    // The same neighbor can appear in both CDP and LLDP: keep the first seen
    // per local port + remote name (CDP is listed first, and names the far end
    // the way Cisco does).
    const seen = new Set();
    const neighbors = [];
    profile.neighbors.forEach((n, i) => {
      for (const neighbor of n.parse(outputs[`n${i}`] || '', outputs[`w${i}`] || '')) {
        const key = `${normalizePortName(neighbor.localPort)}|${(neighbor.sysName || neighbor.chassisId).toLowerCase().split('.')[0]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        neighbors.push(neighbor);
      }
    });
    const identity = profile.identity
      ? profile.identity.parse(outputs.identity || '')
      : { chassisId: null, sysName: null };
    const result = { neighbors, identity, vlans: null };
    const read = ({ commands: list, parse }, prefix) => parse(
      Object.fromEntries(list.map(({ label }) => [label, outputs[`${prefix}-${label}`]]))
    );
    if (profile.vlans) {
      try {
        result.vlans = read(profile.vlans, 'vlan');
      } catch (error) {
        result.vlanError = error.message;
      }
    }
    if (profile.routes) {
      try {
        result.wan = makeWanSnapshot({ routes: read(profile.routes, 'route') });
      } catch (error) {
        result.wanError = error.message;
      }
    }
    return result;
  }

  /**
   * Port Identity: the raw client tables (MAC table, ARP, interfaces, LAGs,
   * PoE, DHCP snooping) in one SSH session, keyed by the profile's labels.
   * A command the device doesn't know answers with its error text; the
   * parsers in services/ports/parsers/ decide what that means.
   * @returns {Promise<Object>} { macs, arp, ... } command outputs
   */
  async getClientTables(device, credentials) {
    const profile = this.resolveProfile(device);
    if (!profile.clients) throw new Error('No client-table commands for this CLI platform');
    return this.runCommands(device, credentials, profile.clients.map(({ label, command }) => ({ label, command })));
  }

  /**
   * Pull `show version` output (used by the firmware/system pollers).
   */
  async getVersion(device, credentials) {
    const outputs = await this.runCommands(device, credentials, [
      { label: 'version', command: this.resolveProfile(device).version },
    ]);
    return outputs.version || '';
  }

  /**
   * Verify SSH reachability and authentication without pulling config.
   * Returns a shape compatible with the REST testConnection result.
   */
  async testConnection(device, credentials) {
    const startTime = Date.now();
    try {
      const version = await this.getVersion(device, credentials);
      return {
        success: true,
        message: 'SSH connection successful',
        transport: 'ssh',
        testedAt: new Date().toISOString(),
        responseTime: Date.now() - startTime,
        preview: version.split('\n').slice(0, 3).join('\n'),
      };
    } catch (error) {
      return {
        success: false,
        message: error.message,
        transport: 'ssh',
        testedAt: new Date().toISOString(),
        responseTime: Date.now() - startTime,
      };
    }
  }
}

module.exports = new SshDeviceService();
module.exports.driveShell = driveShell;
module.exports.stripEcho = stripEcho;
module.exports.cleanTerminal = cleanTerminal;
