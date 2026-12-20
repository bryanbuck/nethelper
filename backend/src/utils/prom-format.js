/**
 * The Prometheus text exposition format (version 0.0.4), the format
 * Prometheus, VictoriaMetrics, Grafana Alloy and Zabbix's Prometheus
 * preprocessing read. Hand-written instead of prom-client: NetHelper's
 * metrics are built fresh per scrape from the database, not kept in
 * registries, and this is all the format needs.
 *
 * A family: { name, help, type: 'gauge'|'counter', samples: [{ labels, value }] }.
 * Samples whose value is null, undefined or not a finite number are left out,
 * so a missing reading is absent rather than a made-up 0. A family with no
 * samples is left out entirely.
 */

const CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

// Label values come from devices and users (names, locations): cap them so
// one odd row can't bloat every scrape.
const MAX_LABEL_LENGTH = 200;

const NAME_RE = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const LABEL_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function escapeLabelValue(value) {
  let text = String(value);
  if (text.length > MAX_LABEL_LENGTH) text = `${text.slice(0, MAX_LABEL_LENGTH - 1)}…`;
  return text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

const escapeHelp = (text) => String(text).replace(/\\/g, '\\\\').replace(/\n/g, '\\n');

function formatValue(value) {
  if (typeof value === 'boolean') return value ? '1' : '0';
  return String(value);
}

const usable = (value) => typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));

function formatLabels(labels) {
  const parts = Object.entries(labels || {})
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => {
      if (!LABEL_RE.test(k)) throw new Error(`Invalid metric label name: ${k}`);
      return `${k}="${escapeLabelValue(v)}"`;
    });
  return parts.length ? `{${parts.join(',')}}` : '';
}

/** Render families as exposition text, ending with a newline. */
function formatFamilies(families) {
  const lines = [];
  for (const family of families) {
    if (!NAME_RE.test(family.name)) throw new Error(`Invalid metric name: ${family.name}`);
    const samples = (family.samples || []).filter((s) => usable(s.value));
    if (!samples.length) continue;
    lines.push(`# HELP ${family.name} ${escapeHelp(family.help)}`);
    lines.push(`# TYPE ${family.name} ${family.type || 'gauge'}`);
    for (const sample of samples) {
      lines.push(`${family.name}${formatLabels(sample.labels)} ${formatValue(sample.value)}`);
    }
  }
  return lines.length ? `${lines.join('\n')}\n` : '';
}

/** Seconds since the epoch for a Date/string/number, else null. */
function toSeconds(at) {
  if (at === null || at === undefined) return null;
  const ms = at instanceof Date ? at.getTime() : new Date(at).getTime();
  return Number.isFinite(ms) ? ms / 1000 : null;
}

module.exports = { CONTENT_TYPE, MAX_LABEL_LENGTH, formatFamilies, escapeLabelValue, toSeconds };
