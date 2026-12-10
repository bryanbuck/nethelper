/**
 * Port Identity: read one switch's own client tables over a direct transport
 * and return them in one shape, whatever the platform:
 *
 *   device-rest   AOS-CX REST (four GETs on one session), Junos NETCONF (one session)
 *   ssh           AOS-S and IOS/IOS-XE show commands; Junos `| display xml`
 *                 (only reached when NETCONF is off), all in one login
 *
 * The MAC table is required. ARP, interfaces, LAGs, PoE and DHCP snooping are
 * best effort: a missing one leaves that part empty. Read-only.
 */

const devicePollerService = require('../device-poller.service');
const sshDeviceService = require('../ssh-device.service');
const JunosAPI = require('../device-api/junos-api');
const cxLive = require('../device-api/cx-live');
const { parseCxStp } = require('../device-api/cx-stp');
const { detectPlatform, isCxRestCapable } = require('../../utils/device-platform');
const { normalizePortName } = require('../topology/neighbor');
const { parseCxInterfaces, parseCxMacTable, parseCxArp } = require('./parsers/aos-cx-clients');
const { parseAosSClientTables } = require('./parsers/aos-s-clients');
const { parseIosClientTables } = require('./parsers/ios-clients');
const { parseJunosClientTables } = require('./parsers/junos-clients');
const { isCliError } = require('./parsers/client-common');

const SSH_PARSERS = {
  'aos-s': parseAosSClientTables,
  'ios-xe': parseIosClientTables,
  junos: parseJunosClientTables,
};

/** AOS-CX wildcard poe_interface reply -> Map port key -> { status, pdClass, powerW }. */
function parseCxPoe(raw) {
  const poe = new Map();
  for (const [port, entry] of Object.entries(raw || {})) {
    const p = cxLive.normalizePoe(cxLive.unwrapPoe(entry) || {});
    if (!p.status) continue;
    poe.set(normalizePortName(port), { status: p.status, pdClass: p.pdClass ?? null, powerW: p.powerW ?? null });
  }
  return poe;
}

async function readCx(device, credentials) {
  const raw = await devicePollerService.withCxSession(device, credentials, (api) => api.getClientTables());
  const ifaces = parseCxInterfaces(raw.interfaces);
  const { observations, infraPorts } = parseCxMacTable(raw.macs, ifaces);
  return {
    observations,
    infraPorts,
    arp: parseCxArp(raw.arp),
    ifaces,
    poe: parseCxPoe(raw.poe),
    // null: spanning tree wasn't read, so the stored state is kept.
    stp: raw.stpError ? null : parseCxStp(raw.stp),
    bindings: [],
    label: 'AOS-CX REST',
    warnings: [
      ...(raw.arpError ? [`ARP: ${raw.arpError}`] : []),
      ...(raw.stpError ? [`Spanning tree: ${raw.stpError}`] : []),
    ],
  };
}

async function readJunosNetconf(device, credentials) {
  const raw = await new JunosAPI(device, credentials).getClientTables();
  return {
    ...parseJunosClientTables(raw),
    label: 'Junos NETCONF',
    warnings: raw.errors?.arp ? [`ARP: ${raw.errors.arp}`] : [],
  };
}

async function readSsh(device, credentials) {
  const platform = detectPlatform(device);
  const parse = SSH_PARSERS[platform];
  if (!parse) throw new Error(`No client-table reader for platform "${platform || 'unknown'}"`);
  const outputs = await sshDeviceService.getClientTables(device, credentials);
  const warnings = [];
  // An ARP table that answers with an error is worth a warning; a switch
  // without PoE or DHCP snooping is not.
  if (outputs.arp && isCliError(outputs.arp)) warnings.push(`ARP: ${String(outputs.arp).trim().split('\n')[0]}`);
  return { ...parse(outputs), label: 'SSH', warnings };
}

/**
 * @param device       Device row
 * @param credentials  decrypted device credential
 * @param transport    'device-rest' | 'ssh'
 * @returns {Promise<{ observations, infraPorts, arp, ifaces, poe, stp?, bindings, label, warnings }>}
 * @throws the transport's error; Junos NETCONF being off has code NETCONF_UNAVAILABLE
 */
async function readDirect(device, credentials, transport) {
  if (transport === 'device-rest') {
    if (isCxRestCapable(device)) return readCx(device, credentials);
    if (detectPlatform(device) === 'junos') return readJunosNetconf(device, credentials);
    throw new Error(`No client-table reader for platform "${detectPlatform(device) || 'unknown'}"`);
  }
  if (transport === 'ssh') return readSsh(device, credentials);
  throw new Error(`Unknown direct transport "${transport}"`);
}

module.exports = { readDirect, parseCxPoe };
