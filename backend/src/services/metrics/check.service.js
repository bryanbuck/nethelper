/**
 * GET /metrics/check (ROADMAP item 27, phase B): NetHelper's verdict as a
 * Nagios plugin result, for Nagios, Icinga, Naemon or anything that runs
 * check plugins (deploy/monitoring/check_nethelper reads it).
 *
 *   - one device (`device` = id, name, IP, serial or MAC): its displayed
 *     status (effectiveStatus) and its open, unacknowledged alerts.
 *     online/maintenance OK, warning WARNING, offline CRITICAL, no status at
 *     all (no ping, cloud or deciding check result) UNKNOWN. An open warning
 *     or critical alert raises the state to match. The worst wins.
 *   - the fleet (no `device`): open, unacknowledged alerts in the token's
 *     scope, critical → CRITICAL, warning → WARNING, else OK. Acknowledged
 *     alerts and info alerts don't change the state; device counts go in the
 *     performance data.
 *
 * NetHelper's alert rules (Settings → Alerts) stay the one place thresholds
 * live: the outside tool mirrors the verdict, it doesn't re-derive it.
 * Output: `NETHELPER <STATE> - <summary> | <perfdata>`, one line.
 */
const { getPrisma } = require('../../config/database');
const { effectiveStatus } = require('../../utils/device-status');
const { CHECK_STATES } = require('../../constants/monitoring');
const metricsService = require('./metrics.service');

const MAX_TITLES = 3;
// Which state is worse when two are combined (UNKNOWN below WARNING: an alert
// on a device without a status still says something is wrong).
const RANK = { OK: 0, UNKNOWN: 1, WARNING: 2, CRITICAL: 3 };
const worst = (...states) => states.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'OK');

/** Plugin text: one line, no `|` (it starts the performance data). */
const clean = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\|/g, '/').trim();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function perfLine(perf) {
  return perf
    .filter((p) => Number.isFinite(p.value))
    .map((p) => `${p.label}=${p.value}${p.uom || ''};;;0`)
    .join(' ');
}

function result(state, summary, perf = []) {
  const perfdata = perfLine(perf);
  return {
    state,
    code: CHECK_STATES[state],
    summary: clean(summary),
    perfdata,
    output: `NETHELPER ${state} - ${clean(summary)}${perfdata ? ` | ${perfdata}` : ''}`,
  };
}

function alertState(open) {
  if (open.some((a) => a.severity === 'critical')) return 'CRITICAL';
  if (open.some((a) => a.severity === 'warning')) return 'WARNING';
  return 'OK';
}

function alertsText(open) {
  const counted = open.filter((a) => a.severity === 'critical' || a.severity === 'warning');
  if (!counted.length) return '';
  const titles = counted.slice(0, MAX_TITLES).map((a) => clean(a.title)).join('; ');
  const more = counted.length > MAX_TITLES ? ` and ${counted.length - MAX_TITLES} more` : '';
  return `${plural(counted.length, 'open alert')}: ${titles}${more}`;
}

const STATUS_STATE = { online: 'OK', maintenance: 'OK', warning: 'WARNING', offline: 'CRITICAL' };
const STATUS_SELECT = {
  managementMode: true, pingEnabled: true, pingStatus: true, checkStatus: true, cloudStatus: true,
};

// Even direct devices have a required cloudStatus (default offline). Only a
// cloud-managed device has a cloud observation. A disabled ping may be stale.
function observedStatus(device) {
  const { managementMode, checkStatus } = device;
  const pingStatus = device.pingEnabled === false ? null : device.pingStatus;
  const cloudStatus = managementMode === 'cloud' ? device.cloudStatus : null;
  if (!checkStatus && !pingStatus && !cloudStatus) return null;
  return effectiveStatus({ managementMode, checkStatus, pingStatus, cloudStatus });
}

async function checkDevice(ref, scope) {
  const { resolveDevice } = require('../ai/tools/helpers'); // eslint-disable-line global-require
  let device;
  try {
    device = await resolveDevice(ref, scope, {
      select: {
        id: true, name: true, ipAddress: true, pingResponseTime: true, ...STATUS_SELECT,
      },
    });
  } catch (error) {
    if (error.code === 'NOT_FOUND') return result('UNKNOWN', `No device matches "${clean(ref).slice(0, 100)}"`);
    if (error.code === 'AMBIGUOUS') return result('UNKNOWN', error.message);
    throw error;
  }

  const open = await getPrisma().alert.findMany({
    where: { deviceId: device.id, status: 'open', severity: { in: ['critical', 'warning'] } },
    select: { severity: true, title: true },
    orderBy: [{ severity: 'asc' }, { lastSeenAt: 'desc' }], // 'critical' sorts before 'warning'
  });

  const status = observedStatus(device);
  const state = worst(STATUS_STATE[status] || 'UNKNOWN', alertState(open));

  const who = `${clean(device.name)}${device.ipAddress && device.ipAddress !== device.name ? ` (${device.ipAddress})` : ''}`;
  const rtt = device.pingEnabled !== false && device.pingStatus === 'online' && Number.isFinite(device.pingResponseTime)
    ? device.pingResponseTime : null;
  const parts = [status
    ? `${who} is ${status}${rtt !== null ? `, ping ${rtt} ms` : ''}`
    : `${who}: NetHelper has no status for it (${device.pingEnabled === false ? 'ping is off' : 'not pinged yet'}, no cloud status)`];
  const alerts = alertsText(open);
  if (alerts) parts.push(alerts);

  return result(state, parts.join('; '), [
    ...(rtt !== null ? [{ label: 'rtt', value: rtt / 1000, uom: 's' }] : []),
    { label: 'open_alerts', value: open.length },
  ]);
}

async function checkFleet(scope) {
  const prisma = getPrisma();
  const via = metricsService.scopedVia(scope);
  const [open, acknowledged, devices] = await Promise.all([
    prisma.alert.findMany({
      where: { ...via, status: 'open', severity: { in: ['critical', 'warning'] } },
      select: { severity: true, title: true },
      orderBy: [{ severity: 'asc' }, { lastSeenAt: 'desc' }],
    }),
    prisma.alert.count({ where: { ...via, status: 'acknowledged' } }),
    prisma.device.findMany({
      where: metricsService.scopedDevices(scope),
      select: STATUS_SELECT,
    }),
  ]);

  const counts = { online: 0, warning: 0, offline: 0 };
  for (const d of devices) {
    const s = observedStatus(d);
    if (s && s in counts) counts[s] += 1;
  }
  const critical = open.filter((a) => a.severity === 'critical').length;
  const warning = open.length - critical;
  const state = alertState(open);

  const parts = [];
  if (open.length) {
    parts.push(alertsText(open));
  } else {
    parts.push('no open critical or warning alerts');
  }
  if (acknowledged) parts.push(`${acknowledged} acknowledged`);
  parts.push(`${plural(devices.length, 'device')}: ${counts.online} online, ${counts.warning} warning, ${counts.offline} offline`);

  return result(state, parts.join('; '), [
    { label: 'devices', value: devices.length },
    { label: 'online', value: counts.online },
    { label: 'warning', value: counts.warning },
    { label: 'offline', value: counts.offline },
    { label: 'alerts_critical', value: critical },
    { label: 'alerts_warning', value: warning },
    { label: 'alerts_acknowledged', value: acknowledged },
  ]);
}

/**
 * @param {{ role, deviceScope }} access
 * @param {{ device?: string }} [options]
 * @returns {Promise<{ state, code, summary, perfdata, output }>}
 */
async function check(access, options = {}, { resolveScope } = {}) {
  const resolve = resolveScope || require('../ai/tools/registry').resolveScope; // eslint-disable-line global-require
  const scope = await resolve(access.deviceScope);
  const ref = typeof options.device === 'string' ? options.device.trim() : '';
  return ref ? checkDevice(ref, scope) : checkFleet(scope);
}

module.exports = { check, result, worst };
