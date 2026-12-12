/**
 * Transport Router
 *
 * Resolves which transports, in order of preference, should be used to reach
 * a device for a given operation. Generalizes the hand-rolled if-chains that
 * previously lived in config-backup.service#pullConfig() and the device-api
 * test controller into one declarative lookup over the matrix defined in
 * constants/vendors.js.
 *
 *   resolveTransport(device, 'config') -> ['device-rest']        (AOS-CX)
 *   resolveTransport(device, 'config') -> ['cloud']              (cloud-managed)
 *   resolveTransport(device, 'config') -> ['ssh', 'cloud']       (cloud-managed, sshConfigBackup)
 *   resolveTransport(device, 'test')   -> ['ssh']                (AOS-S)
 *
 * Transports: 'cloud' (the device's CloudIntegration provider),
 * 'device-rest' (per-device REST API), 'ssh' (CLI over ssh2).
 */

const { TRANSPORT_MATRIX, TRANSPORT_FALLBACKS } = require('../constants/vendors');
const { detectPlatform, detectVendor, isCxRestCapable, isNetworkGear } = require('./device-platform');

const OPERATIONS = ['config', 'test', 'poll', 'live', 'topology', 'clients'];

/**
 * @param {Object} device - Device row (managementMode, vendor, platform, type, ...)
 * @param {string} operation - 'config' | 'test' | 'poll' | 'live' | 'topology'
 * @returns {string[]} Ordered transports to attempt (may be empty = unsupported)
 */
function resolveTransport(device, operation) {
  if (!OPERATIONS.includes(operation)) {
    throw new Error(`Unknown transport operation "${operation}" (expected ${OPERATIONS.join('|')})`);
  }

  // A watched device (printer, IoT, server...) is only pinged: no transport,
  // whatever its other columns say.
  if (!isNetworkGear(device)) return [...(TRANSPORT_FALLBACKS.endpoint[operation] || [])];

  // Cloud-managed devices route through their cloud provider. Exception,
  // preserved from the original pullConfig(): a directly-reachable AOS-CX
  // switch is still read over device REST even when cloud-managed (local REST
  // reads keep working under Central management and return the full running
  // config). That preference is expressed by the caller checking device-rest
  // eligibility first; here we only rank, so for cloud devices we return the
  // device row's matrix transports first when they exist, then 'cloud'.
  const key = `${detectVendor(device)}/${detectPlatform(device)}`;
  const row = TRANSPORT_MATRIX[key]
    || (device?.type === 'switch' ? TRANSPORT_FALLBACKS['unknown-switch'] : TRANSPORT_FALLBACKS.default);
  const transports = row[operation] || [];

  // Live state is a read-only local watch. Cloud planes aren't a live source,
  // so a cloud-managed device gets only its direct device-rest transport (an
  // AOS-CX switch under Central still serves local REST reads and
  // notifications), and nothing when it has no reachable IP.
  if (operation === 'live') {
    if (device?.managementMode === 'cloud') {
      return device.ipAddress ? transports.filter((t) => t === 'device-rest') : [];
    }
    return [...transports];
  }

  // Topology (neighbors) and clients (Port Identity: MAC/ARP tables, cloud
  // wired clients) are read-only: local REST when the device has an IP, then
  // the cloud plane (a provider capability, which may be unsupported).
  // The one SSH exception, opt-in per device (`sshClientReads`): a client
  // read may also use the switch's own tables over SSH, e.g. the ARP table of
  // a cloud-managed AOS-S that routes a VLAN, which its cloud doesn't report.
  if ((operation === 'topology' || operation === 'clients') && device?.managementMode === 'cloud') {
    const sshToo = operation === 'clients' && device.sshClientReads === true;
    const direct = device.ipAddress ? transports.filter((t) => t === 'device-rest' || (sshToo && t === 'ssh')) : [];
    return [...direct, 'cloud'];
  }

  if (device?.managementMode === 'cloud') {
    // device-rest survives ahead of the cloud plane (AOS-CX case above);
    // ssh does not, with one opt-in per device (`sshConfigBackup`): a config
    // backup may read the running-config over SSH, e.g. an AOS-S under Central,
    // whose cloud config endpoint is unverified. Test and poll never SSH it.
    const sshToo = operation === 'config' && device.sshConfigBackup === true && Boolean(device.ipAddress);
    const direct = transports.filter((t) => t === 'device-rest' || (sshToo && t === 'ssh'));
    return [...direct, 'cloud'];
  }

  return [...transports];
}

/**
 * Whether the per-device "also read its tables over SSH" switch applies: a
 * cloud-managed switch whose platform reads clients over SSH. The setting
 * itself is `Device.sshClientReads`.
 */
function sshClientReadsApplies(device) {
  if (!isNetworkGear(device) || device?.managementMode !== 'cloud' || device?.type !== 'switch') return false;
  const row = TRANSPORT_MATRIX[`${detectVendor(device)}/${detectPlatform(device)}`];
  return Boolean(row?.clients?.includes('ssh'));
}

/**
 * Whether the per-device "back up its config over SSH" switch applies: a
 * cloud-managed switch whose platform backs up over SSH. The setting itself is
 * `Device.sshConfigBackup`.
 */
function sshConfigBackupApplies(device) {
  if (!isNetworkGear(device) || device?.managementMode !== 'cloud' || device?.type !== 'switch') return false;
  const row = TRANSPORT_MATRIX[`${detectVendor(device)}/${detectPlatform(device)}`];
  return Boolean(row?.config?.includes('ssh'));
}

/**
 * Whether a firmware/system poll can read this device itself, judged from the
 * row alone (nothing is contacted): { available, reason }. reason is null when
 * available, else 'cloud-only' (only its cloud reaches it), 'no-transport' (no
 * local reader for its platform), 'no-ip', 'no-credential', or 'unsupported'
 * (a watched device: nothing ever reads it). Mirrors the
 * readers in device-poller.service.js readVersion(): device REST means AOS-CX
 * REST or Junos NETCONF.
 */
function localPollAvailability(device) {
  if (!isNetworkGear(device)) return { available: false, reason: 'unsupported' };
  const readable = resolveTransport(device, 'poll').some((t) =>
    t === 'ssh' || (t === 'device-rest' && (isCxRestCapable(device) || detectPlatform(device) === 'junos')));
  if (!readable) {
    return { available: false, reason: device?.managementMode === 'cloud' ? 'cloud-only' : 'no-transport' };
  }
  if (!device.ipAddress) return { available: false, reason: 'no-ip' };
  if (!device.apiCredentialId) return { available: false, reason: 'no-credential' };
  return { available: true, reason: null };
}

/**
 * Whether a poll can read the device's boot images (primary/secondary,
 * default, booted): today only AOS-CX REST reports them. Same shape and
 * reasons as localPollAvailability, plus 'unsupported' for other platforms.
 */
function imagePollAvailability(device) {
  if (!isCxRestCapable(device) || !resolveTransport(device, 'poll').includes('device-rest')) {
    return { available: false, reason: 'unsupported' };
  }
  return localPollAvailability(device);
}

module.exports = {
  resolveTransport, localPollAvailability, imagePollAvailability, sshClientReadsApplies, sshConfigBackupApplies,
};
