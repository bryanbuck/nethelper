/**
 * A device's displayed status. Ping is NetHelper's own view of reachability,
 * so it comes first; a device ping doesn't cover falls back to its cloud's
 * view. When the two disagree about a cloud-managed device, it is `warning`:
 * - its cloud reports it online but it fails ping: it's up, but NetHelper
 *   can't reach it (no route, a firewall dropping ICMP);
 * - its cloud reports it offline but its address answers ping: something
 *   answers, maybe not this device (a cloud can keep an offline device's old
 *   IP after another device took it; seen with Central on 2026-10-20).
 *
 * A watched device whose status a service check decides (`checkStatus`, set
 * by services/checks/device-status.js) shows that check's status: ping is
 * then context only.
 *
 * A device nothing has observed (a direct device not pinged yet, or with ping
 * turned off) is `unknown`, not offline. Device.cloudStatus is required and
 * defaults to offline, so it counts only for a cloud-managed device: callers
 * must select managementMode.
 *
 * Mirrored by `effectiveStatus` in frontend/src/models/Device.js.
 */

// Displayed only, never stored: nothing has observed the device.
const UNKNOWN = 'unknown';

/** One of the DeviceStatus values, or 'unknown'. */
function effectiveStatus(device) {
  const {
    pingStatus, cloudStatus, managementMode, checkStatus,
  } = device || {};
  if (checkStatus) return checkStatus;
  if (managementMode === 'cloud') {
    if (pingStatus === 'offline' && cloudStatus === 'online') return 'warning';
    if (pingStatus === 'online' && cloudStatus === 'offline') return 'warning';
  }
  return pingStatus || (managementMode === 'cloud' && cloudStatus) || UNKNOWN;
}

const CLOUD_UP_PING_DOWN = { pingStatus: 'offline', managementMode: 'cloud', cloudStatus: 'online' };
const CLOUD_DOWN_PING_UP = { pingStatus: 'online', managementMode: 'cloud', cloudStatus: 'offline' };

/** A Prisma `where` matching devices whose effectiveStatus() is `status`. */
function statusWhere(status) {
  // checkStatus is a DeviceStatus column, which has no 'unknown'.
  if (status === UNKNOWN) return { AND: [{ checkStatus: null }, pingThenCloudWhere(status)] };
  return { OR: [{ checkStatus: status }, { AND: [{ checkStatus: null }, pingThenCloudWhere(status)] }] };
}

/** statusWhere() for a device no check decides: ping, then the cloud. */
function pingThenCloudWhere(status) {
  if (status === UNKNOWN) return { pingStatus: null, managementMode: 'direct' };
  const byPingThenCloud = [
    { pingStatus: status },
    { AND: [{ pingStatus: null }, { managementMode: 'cloud' }, { cloudStatus: status }] },
  ];
  if (status === 'warning') return { OR: [...byPingThenCloud, CLOUD_UP_PING_DOWN, CLOUD_DOWN_PING_UP] };
  if (status === 'offline') {
    return { OR: [{ AND: [{ pingStatus: 'offline' }, { NOT: CLOUD_UP_PING_DOWN }] }, byPingThenCloud[1]] };
  }
  if (status === 'online') {
    return { OR: [{ AND: [{ pingStatus: 'online' }, { NOT: CLOUD_DOWN_PING_UP }] }, byPingThenCloud[1]] };
  }
  return { OR: byPingThenCloud };
}

module.exports = { effectiveStatus, statusWhere, UNKNOWN };
