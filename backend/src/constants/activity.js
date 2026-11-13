/**
 * Activity feed categories (services/activity.service.js), mirrored by
 * frontend/src/models/activity.js. `port` (port link/PoE/live-monitor
 * changes) is raw and chatty, so it is off unless asked for. `watched` is the
 * status and address changes of watched devices (Device.type 'endpoint'),
 * kept apart from `status` so they can be filtered out of the fleet's.
 */
const ACTIVITY_CATEGORIES = ['status', 'restart', 'config', 'alert', 'cloud-alarm', 'watched', 'port'];
const DEFAULT_ACTIVITY_CATEGORIES = ['status', 'restart', 'config', 'alert', 'cloud-alarm', 'watched'];

module.exports = { ACTIVITY_CATEGORIES, DEFAULT_ACTIVITY_CATEGORIES };
