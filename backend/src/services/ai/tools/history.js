/**
 * What happened over time: one device's status timeline, and the fleet's
 * Activity feed. Data class `inventory`, every role (the History tab and the
 * Activity page are). Port link/PoE events are network data, so the feed's
 * `port` category needs the `network` class too.
 */
const historyService = require('../../device-history.service');
const activityService = require('../../activity.service');
const { ACTIVITY_CATEGORIES } = require('../../../constants/activity');
const { getPrisma } = require('../../../config/database');
const { defineTool, ToolError } = require('./registry');
const {
  DEVICE_ARG, limitArg, resolveDevice, alertText,
} = require('./helpers');

const MAX_SEGMENTS = 100;
const MAX_MARKERS = 50;
const VENDORS = ['aruba', 'juniper', 'cisco', 'other'];

/** The newest `max` of a time-ordered list, saying how many were left out. */
function newest(list, max) {
  return list.length > max ? { items: list.slice(-max), omitted: list.length - max } : { items: list, omitted: 0 };
}

defineTool({
  name: 'device_history',
  title: 'Device history',
  description: 'A device\'s status over a window (4h, 24h, 7d or 30d): when NetHelper\'s ping and its cloud saw it online or '
    + 'offline, the combined status, availability, config backups (and which ones found a change) and restarts. '
    + '"unknown" means no state was recorded yet; it is never guessed.',
  dataClass: 'inventory',
  minRole: 'viewer',
  inputSchema: {
    type: 'object',
    properties: {
      device: DEVICE_ARG,
      range: { type: 'string', enum: ['4h', '24h', '7d', '30d'], default: '24h', description: 'The window, ending now (default 24h)' },
    },
    required: ['device'],
  },
  async run({ device, range }, { scope }) {
    const row = await resolveDevice(device, scope, { select: { id: true, name: true, ipAddress: true } });
    const history = await historyService.getHistory(row.id, { range });
    if (!history) throw new ToolError('NOT_FOUND', `No device matches "${device}".`);
    const lanes = history.lanes.map((lane) => {
      const segments = newest(lane.segments.map((s) => ({ state: s.state, from: s.from, to: s.to, ...(s.reason && { reason: s.reason }) })), MAX_SEGMENTS);
      return {
        lane: lane.key,
        label: lane.label,
        segments: segments.items,
        ...(segments.omitted && { olderSegmentsOmitted: segments.omitted }),
      };
    });
    const markers = newest(history.markers.map((m) => (m.kind === 'restart'
      ? { kind: 'restart', at: m.at }
      : {
        kind: 'backup',
        at: m.at,
        backupId: m.id,
        status: m.status,
        changed: m.changed,
        ...(m.changedSinceId && { changedSinceBackupId: m.changedSinceId }),
        ...(m.error && { error: m.error }),
        ...(m.warning && { warning: m.warning }),
      })), MAX_MARKERS);
    return {
      device: { id: row.id, name: row.name },
      from: history.from,
      to: history.to,
      availability: history.availability,
      lanes,
      markers: markers.items,
      ...(markers.omitted && { olderMarkersOmitted: markers.omitted }),
      note: 'Lanes: ping = NetHelper\'s ping, cloud = what the managing cloud reported, combined = the status NetHelper '
        + 'shows (warning when the two disagree). A backup with changed=true means the config changed some time after '
        + 'the previous successful backup; config_diff shows the change.',
    };
  },
});

/**
 * Within a scoped caller's results, any object naming a device outside the
 * scope (e.g. the switch a watched device moved from) loses everything but
 * that fact.
 */
function scopeData(value, scope) {
  if (scope.all || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => scopeData(v, scope));
  if (typeof value.deviceId === 'string' && !scope.has(value.deviceId)) return { outsideScope: true };
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scopeData(v, scope)]));
}

defineTool({
  name: 'activity',
  title: 'Activity',
  description: 'The fleet\'s recent activity, newest first: status changes, restarts, config changes found by backups, '
    + 'alerts opened and resolved, and cloud alarms raised and cleared. Repeats within 10 minutes are folded (count). '
    + 'Page back with `before` set to the previous answer\'s nextBefore.',
  dataClass: 'inventory',
  minRole: 'viewer',
  inputSchema: {
    type: 'object',
    properties: {
      device: { ...DEVICE_ARG, description: 'Only this device (its id, name, IP address, serial or MAC)' },
      categories: {
        type: 'array',
        maxItems: ACTIVITY_CATEGORIES.length,
        items: { type: 'string', enum: ACTIVITY_CATEGORIES },
        description: 'Which kinds (default status, restart, config, alert, cloud-alarm). "watched" adds watched devices\' '
          + 'status and moves, "port" port link and PoE changes (chatty).',
      },
      vendor: { type: 'string', enum: VENDORS, description: 'Only devices from this vendor' },
      before: { type: 'string', maxLength: 40, description: 'Only items older than this ISO timestamp' },
      limit: limitArg(30, 100),
    },
  },
  async run({
    device, categories, vendor, before, limit,
  }, { scope, access }) {
    if (categories?.includes('port') && !(access.dataClasses || []).includes('network')) {
      throw new ToolError('INVALID_ARGUMENTS', 'The "port" category needs the network data class, which this token does not have.');
    }
    const deviceId = device
      ? (await resolveDevice(device, scope, { select: { id: true, name: true, ipAddress: true } })).id
      : undefined;
    let page;
    try {
      page = await activityService.list({
        categories,
        deviceId,
        vendor,
        before,
        limit,
        deviceIds: scope.all ? null : [...scope.deviceIds],
      });
    } catch (error) {
      if (error instanceof activityService.ActivityError) throw new ToolError('INVALID_ARGUMENTS', error.message);
      throw error;
    }
    // Alert text that names clients follows the caller's classes (alertText).
    const textIds = page.items.filter((i) => i.kind === 'alert' && i.rule === 'port.expected-client').map((i) => i.alertId);
    const alertData = textIds.length
      ? new Map((await getPrisma().alert.findMany({ where: { id: { in: textIds } }, select: { id: true, data: true } }))
        .map((a) => [a.id, a.data]))
      : new Map();
    return {
      // Who approved a baseline, and their note, stay in NetHelper.
      items: page.items.map(({
        id: _id, deviceId: _deviceId, acceptedBy: _acceptedBy, note: _note, ...item
      }) => scopeData({
        ...item,
        ...(item.kind === 'alert' && alertText({ ...item, data: alertData.get(item.alertId) }, { access, scope })),
        device: item.device ? { id: item.device.id, name: item.device.name, ...(item.device.deleted && { deleted: true }) } : null,
      }, scope)),
      nextBefore: page.nextBefore,
      categories: page.categories,
    };
  },
});

module.exports = { scopeData };
