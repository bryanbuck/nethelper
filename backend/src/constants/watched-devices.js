/**
 * Watched devices: things on the network that are not network gear (printers,
 * cameras, IoT devices, servers, ...) and that NetHelper only keeps an eye on
 * with ping. A watched device is a Device row with type WATCHED_TYPE and a
 * category from WATCHED_CATEGORIES; it has no vendor/platform, credential or
 * cloud integration, and no transport ever reaches it
 * (utils/device-platform.js isNetworkGear, utils/transport-router.js).
 *
 * Mirrored by frontend/src/models/watched-devices.js (parity-tested).
 */
const WATCHED_TYPE = 'endpoint';

const WATCHED_CATEGORIES = ['printer', 'camera', 'phone', 'iot', 'server', 'firewall', 'ups', 'other'];

// Values of the Devices list `class` filter.
const DEVICE_CLASSES = ['network', 'watched'];

// Alert rule raised for a watched device that stopped answering ping, only
// when the device has alertWhenOffline on (constants/alert-rules.js).
const WATCHED_OFFLINE_RULE = 'device.watched-offline';

// How long a watched device stays offline before its alert opens, per device
// (Device.alertDelaySeconds; null = the rule's settle time, Settings -> Alerts).
// 0 = as soon as the ping monitor calls it offline (3 missed sweeps, about 3 min).
const ALERT_DELAYS = [0, 900, 3600];

module.exports = { WATCHED_TYPE, WATCHED_CATEGORIES, DEVICE_CLASSES, WATCHED_OFFLINE_RULE, ALERT_DELAYS };
