/**
 * Activity feed categories (services/activity.service.js), mirrored by
 * frontend/src/models/activity.js. `port` (port link/PoE/live-monitor
 * changes) is raw and chatty, so it is off unless asked for. `watched` is the
 * status and address changes of watched devices (Device.type 'endpoint'),
 * kept apart from `status` and off by default: hundreds of sleepy small
 * devices would otherwise crowd the fleet's feed (decided 2026-11-27).
 */
const ACTIVITY_CATEGORIES = ['status', 'restart', 'config', 'alert', 'cloud-alarm', 'watched', 'check', 'port'];
const DEFAULT_ACTIVITY_CATEGORIES = ['status', 'restart', 'config', 'alert', 'cloud-alarm'];

// A feed item's id: `event:<uuid>`, `backup:<uuid>`, `baseline:<uuid>`, `check:<uuid>`,
// `alert:<uuid>[:opened|resolved]`, `cloud-alarm:<uuid>[:raised|cleared]`.
const UUID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';
const ID = new RegExp(`^(?:(event|backup|baseline|check):(${UUID})|(alert):(${UUID})(?::(opened|resolved))?|(cloud-alarm):(${UUID})(?::(raised|cleared))?)$`);

/** { kind, id, phase } of a feed item's id, or null when it isn't one. */
function parseActivityId(value) {
  const m = ID.exec(String(value || ''));
  return m && { kind: m[1] || m[3] || m[6], id: m[2] || m[4] || m[7], phase: m[5] || m[8] || null };
}

module.exports = { ACTIVITY_CATEGORIES, DEFAULT_ACTIVITY_CATEGORIES, parseActivityId };
