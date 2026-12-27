/**
 * Configuration text as it is compared with an approved baseline (config
 * drift, ROADMAP item 10): the lines that change without anyone changing the
 * configuration are taken out. Used for the verdict and for the diff shown,
 * so the two always agree. Stored backups stay as captured.
 *
 * Left out, seen in real backups unless noted (2026-10 to 12):
 *   - the software version line: AOS-CX `!Version AOS-CX FL.10.16.1006`,
 *     Junos `set version 24.4R2.21`, IOS `version 15.0`. The defaults a new
 *     version adds to the config do count.
 *   - the AOS-S header (`; JL258A Configuration Editor; Created on release
 *     #WC.16.11.0015`, `; Ver #14:67.6f...`, `Running configuration:`)
 *   - AOS-S lines broken at 80 columns are joined back
 *   - AOS-CX JSON: change counters (`cfg_version`, `aclv4_in_cfg_version`)
 *   - Mist JSON: `modified_time`, `created_time`
 *   - trailing spaces, blank lines at either end, the order of JSON keys
 * IOS timestamps and byte counts are already dropped at capture (ios-cli.js).
 */
const { unwrapAosS } = require('./config-scrub');

const AOS_S_HEADER = /^; \S+ Configuration Editor; Created on release\b/m;
const CLI_IGNORED = [
  /^!Version (?:Aruba)?(?:AOS|OS)-CX\b/,
  /^version \d+\.\d+$/, // IOS
];
const AOS_S_IGNORED = [
  /^; \S+ Configuration Editor; Created on release\b/,
  /^; Ver #[0-9a-f]+:[0-9a-f.:]+$/i,
  /^Running configuration:$/,
];
const JUNOS_IGNORED = [/^set version \S+$/];

const JSON_IGNORED = {
  'aoscx-json': /(?:^|_)cfg_version$/,
  'mist-config-json': /^(?:modified|created)_time$/,
};

function normalizeText(text, ignored) {
  const lines = text.split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => !ignored.some((re) => re.test(line)));
  while (lines.length && lines[0] === '') lines.shift();
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.length ? `${lines.join('\n')}\n` : '';
}

function normalizeJson(node, ignoredKey) {
  if (Array.isArray(node)) return node.map((item) => normalizeJson(item, ignoredKey));
  if (!node || typeof node !== 'object') return node;
  return Object.fromEntries(Object.keys(node)
    .filter((key) => !ignoredKey?.test(key))
    .sort()
    .map((key) => [key, normalizeJson(node[key], ignoredKey)]));
}

/**
 * @param {string} text one stored artifact's content
 * @param {string} format the artifact's format (utils/config-format.js)
 * @returns {string}
 */
function normalizeConfig(text, format) {
  const content = String(text ?? '').replace(/\r\n/g, '\n');
  if (/json$/.test(format || '')) {
    try {
      return `${JSON.stringify(normalizeJson(JSON.parse(content), JSON_IGNORED[format]), null, 2)}\n`;
    } catch {
      return normalizeText(content, []); // not JSON after all: compare it as text
    }
  }
  if (format === 'junos-set') return normalizeText(content, JUNOS_IGNORED);
  // The header says it is AOS-S, whatever the device's record says today.
  if (AOS_S_HEADER.test(content)) return normalizeText(unwrapAosS(content), AOS_S_IGNORED);
  return normalizeText(content, CLI_IGNORED);
}

module.exports = { normalizeConfig };
