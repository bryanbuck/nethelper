/**
 * A service check that decides its watched device's status (ServiceCheck
 * `decidesStatus`, at most one per device; decided 2026-12-20, for a device
 * that drops ICMP). While it is on and has a result, the check alone sets
 * `Device.checkStatus`: up = online, degraded = warning, down = offline.
 * effectiveStatus() reads that first, so lists, filters, groups, metrics and
 * the status broadcast follow it; ping keeps running as context only.
 *
 * Here, on every change of the device's check status:
 * - `Device.checkStatus` is written and broadcast (utils/status-broadcast.js);
 * - a `check.<status>` DeviceEvent is recorded (source `check`; `check.unknown`
 *   when the check stops deciding), the History tab's check lane, which
 *   availability and the Status lane follow where it is known;
 * - `device.watched-offline` is raised (when the device asks for offline
 *   alerts) or cleared, in place of the ping monitor, which leaves that
 *   alert alone while a check decides.
 *
 * A check that hasn't run yet (unknown), is turned off, is detached or
 * deleted decides nothing: `checkStatus` goes back to null and ping decides.
 * Network gear never takes a check status (checks are for watched devices
 * and standalone for now).
 */

const { getPrisma } = require('../../config/database');
const logger = require('../../utils/logger');
const alertService = require('../alert.service');
const deviceEvents = require('../device-events.service');
const { effectiveStatus } = require('../../utils/device-status');
const { isNetworkGear } = require('../../utils/device-platform');
const { WATCHED_OFFLINE_RULE } = require('../../constants/watched-devices');
const { CHECK_TYPES } = require('../../constants/checks');

/** A check status as the device status it decides (null: decides nothing). */
const STATUS_FROM_CHECK = { up: 'online', degraded: 'warning', down: 'offline' };

function deviceStatusFrom(check) {
  if (!check || !check.enabled || !check.decidesStatus) return null;
  return STATUS_FROM_CHECK[check.status] || null;
}

const DEVICE_SELECT = {
  id: true,
  name: true,
  type: true,
  managementMode: true,
  pingStatus: true,
  cloudStatus: true,
  checkStatus: true,
  alertWhenOffline: true,
  alertDelaySeconds: true,
};

/**
 * Bring a device's check status in line with its deciding check. Called after
 * every run of a deciding check and after any write that can change which
 * check decides (create, edit, delete, merge). Never throws.
 * @param {string|null} deviceId
 * @param {{ check?: Object }} [opts] - the deciding check as just written, to save a read
 * @returns {Promise<string|null|undefined>} the device's check status, undefined when there is no device
 */
async function syncDevice(deviceId, { check } = {}) {
  if (!deviceId) return undefined;
  try {
    const prisma = getPrisma();
    const device = await prisma.device.findUnique({ where: { id: deviceId }, select: DEVICE_SELECT });
    if (!device) return undefined;
    let decider = null;
    if (!isNetworkGear(device)) {
      decider = check && check.deviceId === deviceId && check.decidesStatus && check.enabled
        ? check
        : await prisma.serviceCheck.findFirst({
          where: { deviceId, decidesStatus: true, enabled: true },
          select: {
            id: true, name: true, type: true, status: true, enabled: true, decidesStatus: true, lastResult: true,
          },
        });
    }
    const next = deviceStatusFrom(decider);
    const previous = device.checkStatus || null;

    if (next !== previous) {
      await prisma.device.update({ where: { id: deviceId }, data: { checkStatus: next } });
      const shown = { ...device, checkStatus: next };
      require('../../utils/status-broadcast').send({ // eslint-disable-line global-require
        deviceId,
        deviceName: device.name,
        status: effectiveStatus(shown),
        checkStatus: next,
        pingStatus: device.pingStatus,
      });
      logger.info(`Device ${device.name} status from its check: ${previous || 'ping'} -> ${next || 'ping'}`);
      await deviceEvents.recordStateIfChanged(
        { id: device.id, name: device.name },
        'check.',
        next || 'unknown',
        'check',
        decider ? { checkId: decider.id, checkName: decider.name } : { released: true },
      );
    }
    reportOfflineAlert(device, decider, next, previous);
    return next;
  } catch (error) {
    logger.warn(`Device ${deviceId}: check status not updated: ${error.message}`);
    return undefined;
  }
}

/**
 * The watched-offline alert while a check decides: raised on every offline
 * result (repeats are no-ops), cleared when the check sees the device up. When
 * the check stops deciding, an alert it raised is cleared unless ping also
 * has the device offline (the ping monitor raises its own on its next sweep).
 */
function reportOfflineAlert(device, decider, next, previous) {
  const subject = { subjectKey: device.id, deviceId: device.id };
  if (next === 'offline') {
    if (!device.alertWhenOffline) return;
    const typeLabel = CHECK_TYPES[decider.type]?.label || decider.type;
    alertService.raise(WATCHED_OFFLINE_RULE, {
      ...subject,
      title: `${device.name} is offline`,
      message: `Its check "${decider.name}" (${typeLabel}) is down${decider.lastResult ? `: ${decider.lastResult}` : ''}.`,
      data: { checkId: decider.id, checkName: decider.name },
    }, { bump: previous !== 'offline', settleSeconds: device.alertDelaySeconds });
  } else if (next) {
    alertService.clear(WATCHED_OFFLINE_RULE, subject);
  } else if (previous && device.pingStatus !== 'offline') {
    alertService.clear(WATCHED_OFFLINE_RULE, subject);
  }
}

module.exports = { syncDevice, deviceStatusFrom, STATUS_FROM_CHECK };
