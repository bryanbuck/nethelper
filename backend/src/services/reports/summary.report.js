/** One page for management, built from the other reports' own figures so they can't differ. */
const { getPrisma } = require('../../config/database');
const availability = require('./availability.report');
const inventory = require('./inventory.report');
const protection = require('./config-protection.report');
const { plural } = require('./report-common');

const SEVERITIES = [['critical', 'Critical'], ['warning', 'Warning'], ['info', 'Info']];
const TOP = 5;
const DAY_MS = 24 * 3600 * 1000;

/** Device alerts that opened in the period, by severity. */
async function readAlerts(period, ids) {
  const rows = ids.length ? await getPrisma().$queryRaw`
    SELECT "severity", count(*)::int AS "opened", (count(*) FILTER (WHERE "status" <> 'resolved'))::int AS "unresolved"
    FROM "Alert" WHERE "deviceId" = ANY(${ids}::text[])
      AND "firstSeenAt" >= ${new Date(period.startMs).toISOString()}::timestamp(3) AND "firstSeenAt" < ${new Date(period.endMs).toISOString()}::timestamp(3)
    GROUP BY "severity"` : [];
  const of = new Map(rows.map((r) => [r.severity, r]));
  return SEVERITIES.map(([key, label]) => ({ key, label, opened: of.get(key)?.opened || 0, unresolved: of.get(key)?.unresolved || 0 }));
}

async function build({ period, filters }) {
  const [up, stock, backups] = await Promise.all([
    availability.read({ period, filters }), inventory.read({ period, filters }), protection.read({ period, filters }),
  ]);
  const alerts = await readAlerts(period, stock.devices.map((d) => d.id));
  const opened = alerts.reduce((n, a) => n + a.opened, 0);
  const alertDays = Number(process.env.ALERT_RETENTION_DAYS) > 0 ? Number(process.env.ALERT_RETENTION_DAYS) : 90;

  const pick = (keys) => availability.FIGURE_COLUMNS.filter((c) => keys.includes(c.key));
  const FEW = pick(['availability', 'shares', 'offline', 'warning', 'outages']);
  return {
    notes: [
      ...availability.coverageNotes(up, period),
      'Device counts, firmware and backups are as of when the report was made; alerts, changes and additions are for the period.',
      ...(Date.now() - period.startMs > alertDays * DAY_MS ? [`Resolved alerts are kept ${alertDays} days, so older ones are missing from the count.`] : []),
    ],
    headline: [
      ...availability.headline(up),
      protection.coverageHeadline(backups),
      { key: 'alerts', label: 'Alerts opened', value: opened, kind: 'number', detail: `${alerts.reduce((n, a) => n + a.unresolved, 0)} not resolved yet` },
      { key: 'devices', label: 'Devices', value: stock.devices.length, kind: 'number', detail: `${stock.added.length} added in this period` },
      {
        key: 'mixedFirmware', label: 'Models with mixed firmware', value: stock.mixed.length, kind: 'number', tone: stock.mixed.length ? 'warning' : null,
        detail: `Of ${plural(stock.models.length, 'model')}`,
      },
    ],
    series: [{ key: 'days', title: 'Time not online', points: up.days.map((d) => ({ day: d.day, estimated: d.estimated, availability: d.availability, shares: d.shares })) }],
    tables: [
      { key: 'sites', title: 'Sites with the lowest availability', columns: [{ key: 'label', label: 'Site', kind: 'text' }, { key: 'devices', label: 'Devices', kind: 'number' }, ...FEW], rows: up.sites.slice(0, TOP) },
      {
        key: 'devices', title: 'Devices with the lowest availability', empty: 'No device was offline in this period.',
        columns: [{ key: 'device', label: 'Device', kind: 'device' }, { key: 'site', label: 'Site', kind: 'text' }, ...FEW],
        rows: up.devices.filter((d) => d.offline > 0).slice(0, TOP),
      },
      ...(up.away.length ? [availability.awayTable(up, TOP)] : []),
      {
        key: 'alerts', title: 'Device alerts',
        columns: [{ key: 'label', label: 'Severity', kind: 'text' }, { key: 'opened', label: 'Opened', kind: 'number' }, { key: 'unresolved', label: 'Not resolved yet', kind: 'number' }],
        rows: alerts,
      },
      {
        key: 'changes', title: 'What changed', columns: [{ key: 'label', label: 'Change', kind: 'text' }, { key: 'count', label: 'Count', kind: 'number' }],
        rows: [
          { label: 'Devices added', count: stock.added.length },
          { key: 'configChanges', label: 'Configuration changes seen', count: backups.changes },
          { label: 'Devices whose configuration changed', count: backups.changed.length },
          { label: 'Config backups that failed', count: backups.failures },
        ],
      },
    ],
  };
}

module.exports = {
  id: 'summary',
  title: 'Network summary',
  description: 'One page: availability, the sites and devices that need attention, alerts, backups and changes.',
  build,
};
