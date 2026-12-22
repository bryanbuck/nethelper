/** Which devices have a recent config backup, and whose config changed. Never any config text. */
const { getPrisma } = require('../../config/database');
const { resolveTransport, sshConfigBackupApplies } = require('../../utils/transport-router');
const {
  siteOf, siteLabel, currentDevices, percent, plural,
} = require('./report-common');

// A weekly schedule and a day to spare.
const RECENT_DAYS = 8;
const DAY_MS = 24 * 3600 * 1000;
// What Meraki keeps settings for, per device (meraki.provider.js DEVICE_SECTIONS).
const MERAKI_TYPES = ['switch', 'access_point', 'gateway'];

/**
 * Why a device that has no backup has none:
 *   'unsupported' - its cloud holds no per-device config (not a gap to close)
 *   a sentence    - something to set up
 *   null          - nothing known to be missing
 */
function backupObstacle(device) {
  const transports = resolveTransport(device, 'config');
  if (!transports.length) return 'unsupported';
  const direct = transports.filter((t) => t !== 'cloud');
  const directReady = direct.length && device.ipAddress && device.apiCredentialId;
  if (directReady) return null;
  if (transports.includes('cloud')) {
    // No integration row: the Central set up in the environment.
    const provider = device.cloudIntegration?.provider || 'aruba_central';
    if (provider === 'juniper_mist' && device.type !== 'access_point') return null;
    if (provider === 'cisco_meraki' && MERAKI_TYPES.includes(device.type)) return null;
    if (sshConfigBackupApplies(device) && !device.sshConfigBackup) return 'Backup over SSH is not turned on for it';
    if (!direct.length) return 'unsupported';
  }
  return device.ipAddress ? 'No credential linked' : 'No IP address';
}

async function read({ period, filters }, now = Date.now()) {
  const prisma = getPrisma();
  const devices = await currentDevices(filters, {
    type: true, vendor: true, model: true, platform: true, managementMode: true, ipAddress: true, apiCredentialId: true, sshConfigBackup: true,
    firmwareVersion: true, cloudIntegration: { select: { provider: true } },
  });
  const ids = devices.map((d) => d.id);
  const from = new Date(period.startMs).toISOString();
  const to = new Date(period.endMs).toISOString();
  // A device's first backup is marked changed with nothing to compare with: not a change.
  const rows = ids.length ? await prisma.$queryRaw`
    WITH b AS (
      SELECT "deviceId", "status"::text AS "status", "hasChanges", "createdAt",
             min("createdAt") FILTER (WHERE "status" = 'success') OVER (PARTITION BY "deviceId") AS "firstGood"
      FROM "ConfigBackup" WHERE "deviceId" = ANY(${ids}::text[])
    )
    SELECT "deviceId",
           max("createdAt") FILTER (WHERE "status" = 'success') AS "lastGood",
           max("createdAt") FILTER (WHERE "status" = 'success' AND "hasChanges" AND "createdAt" > "firstGood"
             AND "createdAt" >= ${from}::timestamp(3) AND "createdAt" < ${to}::timestamp(3)) AS "lastChange",
           (count(*) FILTER (WHERE "status" = 'success' AND "hasChanges" AND "createdAt" > "firstGood"
             AND "createdAt" >= ${from}::timestamp(3) AND "createdAt" < ${to}::timestamp(3)))::int AS "changes",
           (count(*) FILTER (WHERE "status" = 'failed'
             AND "createdAt" >= ${from}::timestamp(3) AND "createdAt" < ${to}::timestamp(3)))::int AS "failures"
    FROM b GROUP BY "deviceId"` : [];
  const backupOf = new Map(rows.map((r) => [r.deviceId, r]));

  const list = devices.map((d) => {
    const b = backupOf.get(d.id) || { lastGood: null, lastChange: null, changes: 0, failures: 0 };
    const obstacle = b.lastGood ? null : backupObstacle(d);
    let state = 'never';
    if (b.lastGood) state = now - b.lastGood.getTime() <= RECENT_DAYS * DAY_MS ? 'current' : 'old';
    else if (obstacle === 'unsupported') state = 'unsupported';
    return { ...d, ...b, state, obstacle };
  });
  const expected = list.filter((d) => d.state !== 'unsupported');
  return {
    devices: list,
    expected,
    current: expected.filter((d) => d.state === 'current'),
    unsupported: list.filter((d) => d.state === 'unsupported'),
    changed: expected.filter((d) => d.changes > 0).sort((a, b) => b.changes - a.changes || a.name.localeCompare(b.name)),
    changes: expected.reduce((n, d) => n + d.changes, 0),
    failures: expected.reduce((n, d) => n + d.failures, 0),
  };
}

const coverage = (data) => percent(data.current.length, data.expected.length);

/** The headline figure the summary and dashboard show too. */
function coverageHeadline(data) {
  const value = coverage(data);
  return {
    key: 'backups', label: 'Backups up to date', value, kind: 'percent', tone: value === null ? null : value === 100 ? 'success' : 'warning',
    detail: data.expected.length
      ? `${data.current.length} of ${plural(data.expected.length, 'device')}, within ${RECENT_DAYS} days`
      : 'No devices that can be backed up',
  };
}

const cell = (d) => ({ id: d.id, name: d.name });
const iso = (date) => (date ? date.toISOString() : null);

async function build({ period, filters }) {
  const data = await read({ period, filters });
  const gaps = data.expected.filter((d) => d.state !== 'current')
    .sort((a, b) => (a.lastGood?.getTime() ?? 0) - (b.lastGood?.getTime() ?? 0) || a.name.localeCompare(b.name));
  const bySite = new Map();
  for (const d of data.expected) {
    const label = siteLabel(siteOf(d));
    const s = bySite.get(label) || { label, devices: 0, current: 0 };
    s.devices += 1;
    if (d.state === 'current') s.current += 1;
    bySite.set(label, s);
  }
  const DEVICE = { key: 'device', label: 'Device', kind: 'device' };
  const SITE = { key: 'site', label: 'Site', kind: 'text' };
  return {
    notes: [
      `A backup counts as up to date for ${RECENT_DAYS} days (a weekly schedule and a day to spare), as of when the report was made. Changes and failures are for the period.`,
      'Changes are counted from the backups still kept, so a schedule that keeps only a few shows fewer; several changes between two backups count as one.',
      ...(data.unsupported.length ? [`${plural(data.unsupported.length, 'device')} left out: NetHelper has no way to back up a configuration of their own (listed under "Cannot be backed up per device").`] : []),
    ],
    headline: [
      coverageHeadline(data),
      { key: 'gaps', label: 'Need attention', value: gaps.length, kind: 'number', tone: gaps.length ? 'warning' : null, detail: `${plural(gaps.filter((d) => d.state === 'never').length, 'device')} never backed up` },
      { key: 'changes', label: 'Config changes', value: data.changes, kind: 'number', detail: `On ${plural(data.changed.length, 'device')}` },
      { key: 'failures', label: 'Failed backups', value: data.failures, kind: 'number', detail: 'In this period' },
    ],
    series: [],
    tables: [
      {
        key: 'gaps', title: 'Without a recent backup', empty: 'Every device that can be backed up has a recent backup.',
        columns: [DEVICE, SITE, { key: 'lastGood', label: 'Last good backup', kind: 'date' }, { key: 'failures', label: 'Failures', kind: 'number' }, { key: 'reason', label: 'To check', kind: 'text' }],
        rows: gaps.map((d) => ({ device: cell(d), site: siteLabel(siteOf(d)), lastGood: iso(d.lastGood), failures: d.failures, reason: d.obstacle })),
      },
      {
        key: 'sites', title: 'By site',
        columns: [{ key: 'label', label: 'Site', kind: 'text' }, { key: 'devices', label: 'Devices', kind: 'number' }, { key: 'current', label: 'Up to date', kind: 'number' }, { key: 'coverage', label: 'Share', kind: 'percent' }],
        rows: [...bySite.values()].map((s) => ({ ...s, coverage: percent(s.current, s.devices) })).sort((a, b) => a.coverage - b.coverage || a.label.localeCompare(b.label)),
      },
      {
        key: 'changed', title: 'Changed in this period', empty: 'No configuration change was seen in this period.',
        columns: [DEVICE, SITE, { key: 'changes', label: 'Changes', kind: 'number' }, { key: 'lastChange', label: 'Last change seen', kind: 'date' }],
        rows: data.changed.map((d) => ({ device: cell(d), site: siteLabel(siteOf(d)), changes: d.changes, lastChange: iso(d.lastChange) })),
      },
      ...(data.unsupported.length ? [{
        key: 'unsupported', title: 'Cannot be backed up per device',
        columns: [DEVICE, SITE, { key: 'model', label: 'Model', kind: 'text' }],
        rows: data.unsupported.map((d) => ({ device: cell(d), site: siteLabel(siteOf(d)), model: d.model })),
      }] : []),
    ],
  };
}

module.exports = {
  id: 'config-protection',
  title: 'Config protection',
  description: 'Devices without a recent backup, failed backups, and which configurations changed.',
  build, read, coverageHeadline, backupObstacle, RECENT_DAYS,
};
