/**
 * What went wrong and what keeps going wrong, from the alerts NetHelper raised
 * and the clouds' own alarms. It looks back only: it raises, changes and
 * predicts nothing.
 *
 * A device that is offline usually raises two alerts, one from ping and one
 * from its cloud. Counted apart, one outage would look like two, so offline
 * alerts of one device that touch are one problem. Every other alert is one.
 *
 * Alert titles and messages are not shown for devices: they can name a client.
 */
const { getPrisma } = require('../../config/database');
const { ALERT_RULES, SEVERITIES } = require('../../constants/alert-rules');
const { CLOUD_PROVIDERS } = require('../../constants/vendors');
const { comparePorts } = require('../../utils/port-order');
const alertService = require('../alert.service');
const {
  siteOf, siteLabel, currentDevices, plural,
} = require('./report-common');

const DAY_MS = 24 * 3600 * 1000;
const OFFLINE_RULES = new Set(['device.offline', 'device.watched-offline', 'device.cloud-offline']);
// The clouds notice minutes after ping does, and can still be catching up when a short outage is over.
const LAG_MINUTES = 15;
const LAG_MS = LAG_MINUTES * 60 * 1000;
// Two accounts of one cloud can both list a device: a sync reads one as offline and the next as online.
const BLIP_MS = 60 * 1000;
// From here on a device is worth a look of its own.
const REPEATS = 3;
const KINDS_SHOWN = 3;
const PORTS_SHOWN = 3;

const ruleLabel = (rule) => ALERT_RULES[rule]?.label || rule;
const days = (name, fallback) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback);

/** The middle value: one alert left open for weeks would carry an average away. */
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** What went wrong, in a few words. */
function kindOf(alerts) {
  if (!OFFLINE_RULES.has(alerts[0].rule)) return ruleLabel(alerts[0].rule);
  return alerts.every((a) => a.rule === 'device.cloud-offline') ? 'Offline in its cloud' : 'Offline';
}

const isBlip = (a) => a.rule === 'device.cloud-offline' && a.status === 'resolved' && a.resolvedAt - a.firstSeenAt < BLIP_MS;

function problemOf(alerts) {
  const open = alerts.filter((a) => a.status !== 'resolved');
  const start = Math.min(...alerts.map((a) => a.firstSeenAt.getTime()));
  const end = open.length ? null : Math.max(...alerts.map((a) => a.resolvedAt.getTime()));
  return {
    deviceId: alerts[0].deviceId,
    kind: kindOf(alerts),
    port: alerts[0].port || null,
    // SEVERITIES run from least to most severe.
    severity: SEVERITIES[Math.max(...alerts.map((a) => SEVERITIES.indexOf(a.severity)))] || alerts[0].severity,
    start,
    end,
    seconds: end === null ? null : Math.round((end - start) / 1000),
    acknowledged: open.length > 0 && open.every((a) => a.status === 'acknowledged'),
  };
}

/** One device's alerts as problems: offline alerts that touch are one, every other alert stands alone. */
function problemsOf(alerts) {
  const problems = alerts.filter((a) => !OFFLINE_RULES.has(a.rule)).map((a) => problemOf([a]));
  let group = null;
  const close = () => { if (group) problems.push(problemOf(group.alerts)); };
  for (const alert of alerts.filter((a) => OFFLINE_RULES.has(a.rule)).sort((a, b) => a.firstSeenAt - b.firstSeenAt)) {
    const start = alert.firstSeenAt.getTime();
    const end = alert.status === 'resolved' ? alert.resolvedAt.getTime() : Infinity;
    // The same rule again within minutes is a second outage; another rule is the same one, seen late.
    const sameOutage = group && (start <= group.end || (start <= group.end + LAG_MS && !group.alerts.some((a) => a.rule === alert.rule)));
    if (sameOutage) {
      group.alerts.push(alert);
      group.end = Math.max(group.end, end);
    } else {
      close();
      group = { alerts: [alert], end };
    }
  }
  close();
  return problems;
}

/** Groups by key, in the order first seen. */
function groupBy(list, keyOf) {
  const groups = new Map();
  for (const item of list) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

function portsText(problems) {
  const ports = [...new Set(problems.map((p) => p.port).filter(Boolean))].sort(comparePorts);
  if (!ports.length) return '';
  return ports.length > PORTS_SHOWN ? ` (${ports.length} ports)` : ` (${ports.length === 1 ? 'port' : 'ports'} ${ports.join(', ')})`;
}

/** "Offline ×9, Config backup failed": the most frequent first. */
function kindsText(problems) {
  const kinds = [...groupBy(problems, (p) => p.kind)].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const shown = kinds.slice(0, KINDS_SHOWN).map(([kind, list]) => `${kind}${portsText(list)}${list.length > 1 ? ` ×${list.length}` : ''}`).join(', ');
  return kinds.length > KINDS_SHOWN ? `${shown} and ${kinds.length - KINDS_SHOWN} more` : shown;
}

const typical = (list) => median(list.filter((x) => x.seconds !== null).map((x) => x.seconds));

async function read({ period, filters }) {
  const prisma = getPrisma();
  const from = new Date(period.startMs);
  const before = new Date(period.endMs);
  const [devices, alertRows, alarmRows, rules] = await Promise.all([
    currentDevices(filters, { type: true }),
    prisma.alert.findMany({
      where: {
        firstSeenAt: { lt: before },
        // Earlier ones still matter: open ones are listed, and one just over may be the start of an outage counted here.
        OR: [{ status: { not: 'resolved' } }, { resolvedAt: { gte: new Date(period.startMs - LAG_MS) } }],
      },
      select: {
        rule: true, severity: true, status: true, dedupKey: true, deviceId: true, port: true, title: true, firstSeenAt: true, acknowledgedAt: true, resolvedAt: true, resolvedBy: true,
      },
      orderBy: { firstSeenAt: 'asc' },
    }),
    prisma.cloudAlarm.findMany({
      where: { raisedAt: { gte: from, lt: before } },
      select: { provider: true, name: true, severity: true, status: true, deviceId: true, raisedAt: true },
      orderBy: { raisedAt: 'asc' },
    }),
    alertService.getRules(),
  ]);
  const byId = new Map(devices.map((d) => [d.id, d]));
  // What belongs to no device can only be told for the whole network.
  const unfiltered = !filters.site && !filters.group && !filters.vendor && filters.class === 'network';
  const kept = (row) => (row.deviceId ? byId.has(row.deviceId) : unfiltered);
  // A merge closes a duplicate's alert; the kept device has its own.
  const alerts = alertRows.filter((a) => kept(a) && a.resolvedBy !== 'merge');
  const opened = (a) => a.firstSeenAt >= from;
  const deviceAlerts = alerts.filter((a) => a.deviceId && !isBlip(a));
  const all = [...groupBy(deviceAlerts, (a) => a.deviceId).values()].flatMap(problemsOf);
  return {
    byId,
    unfiltered,
    alerts: deviceAlerts.filter(opened),
    problems: all.filter((p) => p.start >= period.startMs),
    open: all.filter((p) => p.end === null).sort((a, b) => a.start - b.start),
    blips: alerts.filter((a) => a.deviceId && isBlip(a) && opened(a)).length,
    own: alerts.filter((a) => !a.deviceId && opened(a)),
    alarms: alarmRows.filter(kept),
    rulesOff: rules.filter((r) => !r.enabled).map((r) => r.label),
  };
}

const iso = (ms) => new Date(ms).toISOString();
const text = (key, label) => ({ key, label, kind: 'text' });
const number = (key, label) => ({ key, label, kind: 'number' });
const duration = (key, label) => ({ key, label, kind: 'duration' });
const date = (key, label) => ({ key, label, kind: 'date' });
const DEVICE = { key: 'device', label: 'Device', kind: 'device' };
const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1);
const seconds = (from, to) => Math.max(0, Math.round((to - from) / 1000));

function alertFigures(alerts) {
  const acknowledged = alerts.filter((a) => a.acknowledgedAt);
  return {
    count: alerts.length,
    open: alerts.filter((a) => a.status !== 'resolved').length,
    acknowledged: acknowledged.length,
    // One that joined an outage already acknowledged was never waiting for anyone.
    toAcknowledge: median(acknowledged.filter((a) => a.acknowledgedAt >= a.firstSeenAt).map((a) => seconds(a.firstSeenAt, a.acknowledgedAt))),
    toResolve: median(alerts.filter((a) => a.status === 'resolved').map((a) => seconds(a.firstSeenAt, a.resolvedAt))),
  };
}
const byCount = (a, b) => b.count - a.count || a.label.localeCompare(b.label);

function notes(data, { period, filters }, now) {
  const alertDays = days('ALERT_RETENTION_DAYS', 90);
  const alarmDays = days('CLOUD_ALARM_RETENTION_DAYS', 30);
  const reaches = (kept) => now - period.startMs > kept * DAY_MS;
  return [
    `A problem is an alert NetHelper raised for a device. Offline alerts from ping and from the device's cloud that overlap, or follow within ${LAG_MINUTES} minutes, are one problem. It counts in the period it began in.`,
    'Typical times are the median: half took longer. Problems still open have no length yet and are left out of them.',
    'What is open or acknowledged, and each device\'s site, is as of when the report was made.',
    ...(filters.class === 'watched' ? ['A watched device raises an offline alert only when "Alert when offline" is on for it.'] : []),
    ...(data.blips ? [`${plural(data.blips, 'cloud offline alert')} that cleared within a minute ${data.blips === 1 ? 'is' : 'are'} left out: two accounts of a cloud listing the same device can cause them.`] : []),
    ...(data.unfiltered ? [] : ['With a filter, only what belongs to a device is counted: NetHelper\'s own alerts and cloud alarms without a known device are left out.']),
    ...(data.rulesOff.length ? [`Turned off in the alert rules now, so ${data.rulesOff.length === 1 ? 'it raises' : 'they raise'} nothing: ${data.rulesOff.join(', ')}.`] : []),
    ...(reaches(alertDays) ? [`Resolved alerts are kept ${alertDays} days, so older problems are missing.`] : []),
    ...(reaches(alarmDays) ? [`Cloud alarms are kept ${alarmDays} days, so older ones are missing.`] : []),
    'A deleted device\'s alerts are deleted with it.',
  ];
}

async function build({ period, filters }, now = Date.now()) {
  const data = await read({ period, filters });
  const { byId, problems, open, alerts } = data;
  const device = (id) => ({ id, name: byId.get(id).name });
  const siteName = (id) => siteLabel(siteOf(byId.get(id)));

  const devices = [...groupBy(problems, (p) => p.deviceId)].map(([id, list]) => ({
    device: device(id),
    site: siteName(id),
    problems: list.length,
    kinds: kindsText(list),
    typical: typical(list),
    open: list.filter((p) => p.end === null).length,
    last: iso(Math.max(...list.map((p) => p.start))),
  })).sort((a, b) => b.problems - a.problems || b.last.localeCompare(a.last) || a.device.name.localeCompare(b.device.name));
  const sites = [...groupBy(problems, (p) => siteName(p.deviceId))].map(([label, list]) => ({
    label,
    devices: new Set(list.map((p) => p.deviceId)).size,
    problems: list.length,
    typical: typical(list),
    open: list.filter((p) => p.end === null).length,
  })).sort((a, b) => b.problems - a.problems || a.label.localeCompare(b.label));

  const repeating = devices.filter((d) => d.problems >= REPEATS).length;
  const resolved = problems.filter((p) => p.seconds !== null);
  const all = alertFigures(alerts);
  const unacknowledged = open.filter((p) => !p.acknowledged).length;
  const FIGURES = [
    number('count', 'Alerts'), number('open', 'Still open'), number('acknowledged', 'Acknowledged'), duration('toAcknowledge', 'Typical time to acknowledge'), duration('toResolve', 'Typical time to resolve'),
  ];

  return {
    notes: notes(data, { period, filters }, now),
    headline: [
      { key: 'problems', label: 'Problems', value: problems.length, kind: 'number', detail: `On ${plural(devices.length, 'device')}, from ${plural(alerts.length, 'alert')}` },
      {
        key: 'repeating', label: 'Devices with repeats', value: repeating, kind: 'number', tone: repeating ? 'warning' : null, detail: `${REPEATS} or more problems each`,
      },
      {
        key: 'open', label: 'Open now', value: open.length, kind: 'number', tone: unacknowledged ? 'warning' : null, detail: `${unacknowledged.toLocaleString('en-US')} not acknowledged`,
      },
      { key: 'toResolve', label: 'Typical time to resolve', value: typical(problems), kind: 'duration', detail: `${plural(resolved.length, 'problem')} resolved` },
      {
        key: 'toAcknowledge', label: 'Typical time to acknowledge', value: all.toAcknowledge, kind: 'duration', detail: `${all.acknowledged.toLocaleString('en-US')} of ${plural(alerts.length, 'alert')} acknowledged`,
      },
    ],
    series: [],
    tables: [
      {
        key: 'devices', title: 'By device, most problems first', empty: 'No device had a problem in this period.',
        columns: [DEVICE, text('site', 'Site'), number('problems', 'Problems'), text('kinds', 'What'), duration('typical', 'Typical length'), number('open', 'Still open'), date('last', 'Last began')],
        rows: devices,
      },
      {
        key: 'sites', title: 'By site', empty: 'No site had a problem in this period.',
        columns: [text('label', 'Site'), number('problems', 'Problems'), number('devices', 'Devices affected'), duration('typical', 'Typical length'), number('open', 'Still open')],
        rows: sites,
      },
      {
        key: 'open', title: 'Open now, longest first', note: 'Includes problems that began before this period.', empty: 'Nothing is open.',
        columns: [DEVICE, text('site', 'Site'), text('kind', 'Problem'), text('severity', 'Severity'), date('since', 'Since'), duration('length', 'Open for'), text('acknowledged', 'Acknowledged')],
        rows: open.map((p) => ({
          device: device(p.deviceId), site: siteName(p.deviceId), kind: `${p.kind}${portsText([p])}`, severity: capital(p.severity), since: iso(p.start), length: seconds(p.start, now), acknowledged: p.acknowledged ? 'Yes' : 'No',
        })),
      },
      {
        key: 'types', title: 'Device alerts by type', note: 'Every alert, so an outage seen by ping and by the cloud is in both rows.', empty: 'No device alert opened in this period.',
        columns: [text('label', 'Alert'), ...FIGURES],
        rows: [...groupBy(alerts, (a) => a.rule)].map(([rule, list]) => ({ label: ruleLabel(rule), ...alertFigures(list) })).sort(byCount),
      },
      ...(data.unfiltered ? [{
        key: 'own', title: 'NetHelper and its connections', note: 'Alerts that belong to no device, such as a cloud sync that failed.', empty: 'No such alert opened in this period.',
        columns: [text('label', 'Alert'), text('subject', 'About'), ...FIGURES],
        // The title of the latest: it names the connection, job or check.
        rows: [...groupBy(data.own, (a) => a.dedupKey).values()]
          .map((list) => ({ label: ruleLabel(list[0].rule), subject: list[list.length - 1].title, ...alertFigures(list) })).sort(byCount),
      }] : []),
      {
        key: 'alarms', title: 'Alarms the clouds raised', note: 'As the clouds report them; not part of the figures above. Devices are the ones NetHelper could match.', empty: 'No cloud alarm was raised in this period.',
        columns: [text('label', 'Alarm'), text('cloud', 'Cloud'), text('severity', 'Severity'), number('count', 'Alarms'), number('devices', 'Devices'), number('open', 'Still active'), date('last', 'Last raised')],
        rows: [...groupBy(data.alarms, (a) => JSON.stringify([a.provider, a.name])).values()].map((list) => ({
          label: list[0].name,
          cloud: CLOUD_PROVIDERS[list[0].provider]?.label || list[0].provider,
          severity: capital(list.map((a) => a.severity).sort((a, b) => SEVERITIES.indexOf(b) - SEVERITIES.indexOf(a))[0]),
          count: list.length,
          // Devices NetHelper knows; an alarm can be about a site or a device it doesn't.
          devices: new Set(list.map((a) => a.deviceId).filter(Boolean)).size,
          open: list.filter((a) => a.status === 'active').length,
          last: list[list.length - 1].raisedAt.toISOString(),
        })).sort(byCount),
      },
    ],
  };
}

module.exports = {
  id: 'problems',
  title: 'Problems',
  description: 'What keeps going wrong: the devices and sites with the most problems, what is still open, and how long problems last.',
  build, read, problemsOf, median, kindsText,
};
