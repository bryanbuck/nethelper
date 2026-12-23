/**
 * Built-in alert rules (services/alert.service.js).
 *
 * Each rule opens at most one alert per subject (device, port, integration,
 * scope) and resolves it on its own when the condition clears. Admins can
 * turn a rule off and change its severity and settle time (AlertRule rows
 * override these defaults); the conditions themselves are fixed.
 *
 * callerSeverity: the caller may pass payload.severity, which wins over the
 * rule's (automations pick a severity per Raise alert step).
 *
 * settleSeconds: how long a condition must hold before the alert opens. A
 * condition that clears inside that window never becomes an alert, which is
 * what keeps a PoE phone's boot-time link bounce out of the list.
 *
 * deliverDirect: notifications for the rule are sent from the backend
 * process (notification-channel.service.js), not through the Bull queue.
 * Set on NetHelper's own conditions, which are the ones most likely to be
 * true while Redis (and so the queue) is down: a stalled job must still
 * reach someone.
 */

const SEVERITIES = ['info', 'warning', 'critical'];
const STATUSES = ['open', 'acknowledged', 'resolved'];
const MAX_SETTLE_SECONDS = 3600;

const ALERT_RULES = {
  'device.offline': {
    label: 'Device offline (ping)',
    description: 'The ping monitor marks a device offline after its consecutive-failure threshold.',
    severity: 'critical',
    settleSeconds: 0,
  },
  'device.watched-offline': {
    label: 'Watched device offline',
    description: 'A watched device (a printer, an IoT device, a server...) with "Alert when offline" on stopped answering ping.',
    severity: 'warning',
    // Small devices sleep and reboot; a short outage is in the History tab, not an alert.
    settleSeconds: 300,
  },
  'check.failed': {
    label: 'Service check failing',
    description: 'A service check (a TCP port, web page, TLS certificate, DNS, service greeting or NTP server, tested from the NetHelper server) failed as many times in a row as the check allows, with alerts on for the check. Clears on the next run that passes.',
    severity: 'warning',
    // The check's own "failures before down" already waits; a per-check delay overrides this.
    settleSeconds: 0,
  },
  'check.cert-expiring': {
    label: 'Certificate expiring',
    description: 'A TLS certificate check found a certificate with fewer days left than the check warns at. Clears when a renewed certificate is seen (an expired one fails the check instead).',
    severity: 'warning',
    settleSeconds: 0,
  },
  'ping.sweep-overrun': {
    label: 'Ping sweeps running long',
    description: 'Three ping sweeps in a row took longer than the sweep interval, even after the sweep loosened its own rules, so offline devices are noticed late. Clears on the first sweep that finishes in time.',
    severity: 'warning',
    settleSeconds: 0,
  },
  'ping.capacity': {
    label: 'Ping monitor near capacity',
    description: 'Over the last 6 hours a typical ping sweep used 70% or more of the sweep interval, or half the sweeps only finished in time on loosened rules (usually many devices that never answer). A short outage does not raise it; a standing load does.',
    severity: 'warning',
    settleSeconds: 0,
  },
  'job.overrun': {
    label: 'Scheduled work running long',
    description: 'Three runs in a row of a recurring job (cloud sync, cloud status refresh, cloud alarm poll, topology or port client collection, a config backup schedule) took longer than the time between runs. Overlapping runs are skipped, so its data is older than the schedule says. Clears on the first run that finishes in time.',
    severity: 'warning',
    settleSeconds: 0,
    deliverDirect: true,
  },
  'job.stalled': {
    label: 'Scheduled work stopped',
    description: 'A recurring job (the ping sweep, cloud sync, cloud status refresh, cloud alarm poll, topology or port client collection) has not finished a run for three of its intervals (at least 10 minutes): it stopped being scheduled, or a run never returned. Clears when a run finishes.',
    severity: 'warning',
    settleSeconds: 0,
    deliverDirect: true,
  },
  'system.network-lost': {
    label: 'NetHelper has no network',
    description: 'The NetHelper server has no network route to any device (its adapter, cable, virtual switch or IP settings). Pings and service checks pause, devices keep their last status, and the time counts as not measured in reports. Clears when a route is back. Not detected when NetHelper runs in Docker\'s bridge network.',
    severity: 'critical',
    // About as long as a device takes to be marked offline.
    settleSeconds: 120,
    deliverDirect: true,
  },
  'system.disk-low': {
    label: 'Low disk space',
    description: 'A volume NetHelper writes to (config backups, application backups, the Git mirror, logs) has under 10% free, or under 1 GB on a volume of 10 GB or more. Clears above 15% and 2 GB.',
    severity: 'warning',
    settleSeconds: 0,
    deliverDirect: true,
  },
  'system.event-loop': {
    label: 'NetHelper responding slowly',
    description: 'For five minutes the backend has been too busy to answer promptly (event-loop delay of 250 ms or more), which delays requests, pings and scheduled work alike. Clears when it stays under 100 ms.',
    severity: 'warning',
    settleSeconds: 0,
    deliverDirect: true,
  },
  'system.db-connections': {
    label: 'Database near connection limit',
    description: 'PostgreSQL has 85% or more of its max_connections in use. Clears under 70%.',
    severity: 'warning',
    settleSeconds: 0,
    deliverDirect: true,
  },
  'live.capacity': {
    label: 'Live monitoring at its limit',
    description: 'Devices with Always monitor on are not monitored because the live monitor holds its maximum number of sessions (LIVE_MAX_CONNECTIONS).',
    severity: 'warning',
    settleSeconds: 0,
    deliverDirect: true,
  },
  'device.cloud-offline': {
    label: 'Device offline (cloud)',
    description: 'A cloud provider reports a device offline (at sync, or on the cloud status refresh).',
    severity: 'warning',
    settleSeconds: 0,
  },
  'device.cloud-config': {
    label: 'Config out of sync (cloud)',
    description: 'A cloud provider reports that an online device is not running the config it intends (Central: "Out of sync").',
    severity: 'warning',
    // A config push briefly reads out of sync until the device applies it.
    settleSeconds: 600,
  },
  'live.poe-fault': {
    label: 'PoE fault',
    description: 'A live-monitored switch port reports a PoE fault.',
    severity: 'warning',
    settleSeconds: 30,
  },
  'port.stp-inconsistent': {
    label: 'Port held by spanning tree',
    description: 'Spanning tree holds a switch port inconsistent (Root Guard, Loop Guard, BPDU Guard, PVID mismatch), so no traffic crosses it. Read by Port Identity; a port the cloud already raised an STP alarm for is left to that alarm. A port blocked as the backup path of a redundant link is normal and never alerts.',
    severity: 'warning',
    // Read every Port Identity interval (30 min by default): one read is enough.
    settleSeconds: 0,
  },
  'port.expected-client': {
    label: 'Expected device missing from its port',
    description: 'A port whose note names an expected device (Ports tab, Expected device) doesn\'t have it: it moved to another port, other devices are there instead, or nothing is. Checked after each Port Identity read of the switch; a device that is only quiet still counts as there. Resolves when it is back or the pin is removed.',
    severity: 'warning',
    // Client aging already rides out a quiet device: one read is enough.
    settleSeconds: 0,
  },
  'live.monitor-down': {
    label: 'Live monitor lost',
    description: 'The live monitor lost its session to a device with Always monitor on.',
    severity: 'warning',
    settleSeconds: 120,
  },
  'backup.failed': {
    label: 'Config backup failed',
    description: 'A device or cloud-scope config backup fails (platforms that have nothing to back up are skipped).',
    severity: 'warning',
    settleSeconds: 0,
  },
  'sync.failed': {
    label: 'Cloud sync failed',
    description: 'A device sync from a cloud integration fails after its retries.',
    severity: 'warning',
    settleSeconds: 0,
  },
  'app-backup.failed': {
    label: 'Application backup failed',
    description: 'A scheduled or manual backup of NetHelper itself (database and config files) fails. Clears on the next successful one.',
    severity: 'warning',
    settleSeconds: 0,
  },
  'app-backup.overdue': {
    label: 'Application backup overdue',
    description: 'Scheduled application backups are on, but none has succeeded since the time two scheduled runs back (the schedule stopped firing, or every run since failed). Clears on the next successful one.',
    severity: 'warning',
    settleSeconds: 0,
    deliverDirect: true,
  },
  'app-backup.upload-failed': {
    label: 'Application backup not copied off-host',
    description: 'An application backup was written, but copying it to the SFTP destination failed. The next run retries every archive still kept locally; clears once a copy succeeds.',
    severity: 'warning',
    settleSeconds: 0,
  },
  'ai.budget-low': {
    label: 'AI token budget nearly spent',
    description: 'AI has used 80% of the daily or monthly token budget set in Settings → AI. Clears when the budget is raised, or on the first AI call after it resets (UTC); once it is all spent, "AI token budget spent" takes over.',
    severity: 'info',
    settleSeconds: 0,
  },
  'ai.budget-exhausted': {
    label: 'AI token budget spent',
    description: 'Automation AI steps have used the daily or monthly token budget set in Settings → AI; they fail until it resets (UTC) or is raised. Clears on the first AI step under the budget.',
    severity: 'warning',
    settleSeconds: 0,
  },
  'ai.provider-failed': {
    label: 'AI provider call failed',
    description: 'An automation AI step could not use the model: the provider refused the API key, could not be reached, or did not answer in time. Clears on the next successful call.',
    severity: 'warning',
    settleSeconds: 0,
  },
  'automation.raised': {
    label: 'Raised by automation',
    description: 'An automation\'s Raise alert step. The step may set its own severity; this one is the default.',
    severity: 'warning',
    settleSeconds: 0,
    callerSeverity: true,
  },
};

/** Rules whose notifications skip the queue (deliverDirect). */
const DIRECT_DELIVERY_RULES = new Set(Object.keys(ALERT_RULES).filter((key) => ALERT_RULES[key].deliverDirect));

module.exports = { ALERT_RULES, SEVERITIES, STATUSES, MAX_SETTLE_SECONDS, DIRECT_DELIVERY_RULES };
