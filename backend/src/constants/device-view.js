/**
 * What a Devices-page view (a saved filter) may hold. Mirrored by
 * frontend/src/models/device-view.js (parity-tested); SORT_KEYS also matches
 * device.service.js SORT_FIELDS (tested).
 *
 * Every filter but location takes several values (any of them matches); the
 * URL and GET /devices carry them comma-separated, a saved filter as an array.
 * Location is a single substring match.
 */
const FILTER_KEYS = [
  'status', 'type', 'vendor', 'platform', 'cloud', 'connection', 'monitoring', 'location', 'credential', 'group',
];
const TEXT_FILTER_KEYS = ['location'];
const LIST_FILTER_KEYS = FILTER_KEYS.filter((k) => !TEXT_FILTER_KEYS.includes(k));

// Fixed value sets ('none'/'any' are sentinels beside ids or platform names)
const STATUS_VALUES = ['online', 'offline', 'warning', 'maintenance', 'unknown'];
// Connection: the table's API status column (connected/failed/untested/no-credential)
const CONNECTION_VALUES = ['connected', 'failed', 'untested', 'no-credential'];
// Monitoring: ping turned off (network gear), Always live-monitored
const MONITORING_VALUES = ['ping-off', 'live'];
const NO_VALUE = 'none';
const ANY_VALUE = 'any';

const SORT_KEYS = ['name', 'type', 'managementMode', 'ipAddress', 'location', 'cloudStatus', 'lastSeen', 'status'];

const MAX_SAVED_FILTERS = 50;
const MAX_NAME_LENGTH = 60;
const MAX_VALUE_LENGTH = 200;
// Values one list filter may hold
const MAX_FILTER_VALUES = 50;

module.exports = {
  FILTER_KEYS,
  TEXT_FILTER_KEYS,
  LIST_FILTER_KEYS,
  STATUS_VALUES,
  CONNECTION_VALUES,
  MONITORING_VALUES,
  NO_VALUE,
  ANY_VALUE,
  SORT_KEYS,
  MAX_SAVED_FILTERS,
  MAX_NAME_LENGTH,
  MAX_VALUE_LENGTH,
  MAX_FILTER_VALUES,
};
