/** What is deployed now, and which models run more than one firmware version. */
const { VENDORS } = require('../../constants/vendors');
const {
  TYPE_LABELS, siteOf, siteLabel, currentDevices, plural,
} = require('./report-common');

const text = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });
const vendorLabel = (v) => VENDORS[v]?.label || v;

function countBy(devices, keyOf) {
  const counts = new Map();
  for (const d of devices) counts.set(keyOf(d), (counts.get(keyOf(d)) || 0) + 1);
  return [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || text(a.label, b.label));
}

/**
 * Models and the versions they run. "Most used" is only that: NetHelper
 * doesn't know which version a vendor recommends.
 */
function firmwareByModel(devices) {
  const models = new Map();
  for (const d of devices) {
    const key = `${d.vendor}|${d.type}|${d.model}`;
    const m = models.get(key) || { vendor: vendorLabel(d.vendor), type: TYPE_LABELS[d.type] || d.type, model: d.model, devices: 0, unknown: 0, counts: new Map() };
    m.devices += 1;
    const version = d.firmwareVersion?.trim();
    if (version) m.counts.set(version, (m.counts.get(version) || 0) + 1);
    else m.unknown += 1;
    models.set(key, m);
  }
  return [...models.values()].map(({ counts, ...m }) => {
    const versions = [...counts].sort((a, b) => b[1] - a[1] || text(b[0], a[0]));
    return {
      ...m,
      versions: versions.length,
      mostUsed: versions.length ? `${versions[0][0]} (${versions[0][1]})` : null,
      others: versions.slice(1).map(([v, n]) => `${v} (${n})`).join(', ') || null,
    };
  }).sort((a, b) => b.versions - a.versions || b.devices - a.devices || text(a.model, b.model));
}

async function read({ period, filters }) {
  const devices = await currentDevices(filters, { type: true, vendor: true, model: true, firmwareVersion: true, createdAt: true });
  const models = firmwareByModel(devices);
  return {
    devices,
    models,
    mixed: models.filter((m) => m.versions > 1),
    added: devices.filter((d) => d.createdAt >= period.startMs && d.createdAt < period.endMs).sort((a, b) => b.createdAt - a.createdAt),
  };
}

async function build({ period, filters }) {
  const { devices, models, mixed, added } = await read({ period, filters });
  const sites = countBy(devices, (d) => siteLabel(siteOf(d)));
  const unknown = devices.filter((d) => !d.firmwareVersion?.trim()).length;
  const COUNT = { key: 'count', label: 'Devices', kind: 'number' };
  return {
    notes: [
      'Counts and firmware are as of when the report was made; the period applies only to "Added in this period".',
      '"Most used" is the version most of your devices of that model run, not a recommendation: NetHelper does not know vendors\' recommended releases.',
      ...(unknown ? [`Firmware is not known for ${plural(unknown, 'device')}.`] : []),
    ],
    headline: [
      { key: 'devices', label: 'Devices', value: devices.length, kind: 'number', detail: plural(sites.filter((s) => s.label !== siteLabel(null)).length, 'site') },
      { key: 'models', label: 'Models', value: models.length, kind: 'number' },
      {
        key: 'mixedFirmware', label: 'Models with mixed firmware', value: mixed.length, kind: 'number', tone: mixed.length ? 'warning' : null,
        detail: `${plural(mixed.reduce((n, m) => n + m.devices, 0), 'device')} of those models`,
      },
      { key: 'added', label: 'Added', value: added.length, kind: 'number', detail: 'In this period' },
    ],
    series: [],
    tables: [
      {
        key: 'firmware', title: 'Firmware by model', note: 'Models running the most versions first.',
        columns: [
          { key: 'model', label: 'Model', kind: 'text' }, { key: 'vendor', label: 'Vendor', kind: 'text' }, { key: 'type', label: 'Type', kind: 'text' },
          { key: 'devices', label: 'Devices', kind: 'number' }, { key: 'versions', label: 'Versions', kind: 'number' },
          { key: 'mostUsed', label: 'Most used', kind: 'text' }, { key: 'others', label: 'Others', kind: 'text' }, { key: 'unknown', label: 'Unknown', kind: 'number' },
        ],
        rows: models,
      },
      { key: 'sites', title: 'By site', columns: [{ key: 'label', label: 'Site', kind: 'text' }, COUNT], rows: sites },
      { key: 'types', title: 'By type', columns: [{ key: 'label', label: 'Type', kind: 'text' }, COUNT], rows: countBy(devices, (d) => TYPE_LABELS[d.type] || d.type) },
      { key: 'vendors', title: 'By vendor', columns: [{ key: 'label', label: 'Vendor', kind: 'text' }, COUNT], rows: countBy(devices, (d) => vendorLabel(d.vendor)) },
      {
        key: 'added', title: 'Added in this period', empty: 'No devices were added in this period.',
        columns: [{ key: 'device', label: 'Device', kind: 'device' }, { key: 'model', label: 'Model', kind: 'text' }, { key: 'site', label: 'Site', kind: 'text' }, { key: 'at', label: 'Added', kind: 'date' }],
        rows: added.map((d) => ({ device: { id: d.id, name: d.name }, model: d.model, site: siteLabel(siteOf(d)), at: d.createdAt.toISOString() })),
      },
    ],
  };
}

module.exports = {
  id: 'inventory',
  title: 'Inventory and firmware',
  description: 'What is deployed by site, type, vendor and model, and which models run mixed firmware.',
  build, read, firmwareByModel,
};
