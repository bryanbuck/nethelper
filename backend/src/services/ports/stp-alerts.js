/**
 * The `port.stp-inconsistent` alert, reconciled per switch after each Port
 * Identity read that read spanning tree (port-client.service.js collectAll):
 * one alert per port a guard holds (Root/Loop/BPDU Guard, PVID mismatch),
 * cleared when the port is no longer held. A port blocked as a redundant
 * link's backup never alerts (decided 2026-12-10: guard-held only).
 *
 * A port an active cloud alarm already covers for spanning tree (Central's
 * "Inconsistent STP Port", Meraki's BPDU/root/loop guard alerts, Mist's) is
 * left to that alarm: no second alert for one condition.
 *
 * A read that didn't read spanning tree changes nothing. Never throws.
 */

const { getPrisma } = require('../../config/database');
const alertService = require('../alert.service');
const { guardHeld } = require('./stp');
const { alarmPorts } = require('./alarm-ports');
const logger = require('../../utils/logger');

const RULE = 'port.stp-inconsistent';

// A cloud alarm about spanning tree, by its name, type or summary.
const STP_ALARM = /\b(stp|rstp|mstp|spanning[- ]?tree|bpdu|root[- _]?guard|loop[- _]?guard|loop[- _]?protect|inconsistent)\b/i;

const isStpAlarm = (alarm) => [alarm.name, alarm.type, alarm.summary].some((t) => STP_ALARM.test(String(t || '')));

/** Port keys active STP-related cloud alarms on the device cover. */
async function cloudCoveredPorts(deviceId) {
  const alarms = await getPrisma().cloudAlarm.findMany({
    where: { deviceId, status: 'active' },
    select: {
      name: true, type: true, summary: true, data: true,
    },
  });
  const ports = new Set();
  for (const alarm of alarms) {
    if (!isStpAlarm(alarm)) continue;
    for (const key of alarmPorts(alarm)) ports.add(key);
  }
  return ports;
}

/**
 * @param {Object} device   Device row (id, name)
 * @param {Map|null} stp    port key -> stp, as read this time; null = not read
 * @param {Object} [summary] the stored port summary (for port labels)
 * @returns {Promise<{ held: string[], covered: string[] }|null>} null when not read
 */
async function reconcile(device, stp, summary = {}) {
  if (!(stp instanceof Map)) return null;
  try {
    const heldPorts = [...stp].filter(([, s]) => guardHeld(s));
    const covered = heldPorts.length ? await cloudCoveredPorts(device.id) : new Set();
    const raise = heldPorts.filter(([key]) => !covered.has(key));
    for (const [key, s] of raise) {
      const label = summary[key]?.label || key;
      const reasons = s.inconsistent.join(', ');
      await alertService.raise(RULE, {
        subjectKey: device.id,
        deviceId: device.id,
        port: key,
        title: `Spanning tree holds ${label} on ${device.name}: ${reasons}`,
        message: `${device.name} port ${label} is held inconsistent by ${reasons}; no traffic crosses it until that stops.`,
        data: {
          port: label, reasons: s.inconsistent, state: s.state, role: s.role ?? null,
        },
      }, { bump: false });
    }
    await alertService.clearPortsExcept(RULE, device.id, raise.map(([key]) => key));
    return { held: heldPorts.map(([key]) => key), covered: heldPorts.map(([key]) => key).filter((k) => covered.has(k)) };
  } catch (error) {
    logger.warn(`port-clients: spanning-tree alerts for ${device.name} failed: ${error.message}`);
    return null;
  }
}

module.exports = {
  reconcile, isStpAlarm, cloudCoveredPorts, RULE,
};
