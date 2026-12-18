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

module.exports = { ACTIVITY_CATEGORIES, DEFAULT_ACTIVITY_CATEGORIES };
