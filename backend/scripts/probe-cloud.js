#!/usr/bin/env node
/**
 * READ-ONLY probe of a cloud integration's API, for checking response shapes
 * against what the providers read (first live contact, new parsers).
 *
 * SAFETY:
 *  - Sends GET requests only. Any other method is refused before it is sent.
 *  - --stream (Mist) opens the org's WebSocket and sends `subscribe` messages
 *    only, then closes after --seconds.
 *  - Secrets in replies (PSKs, passwords, tokens) are always replaced by
 *    fingerprints (utils/config-redact.js), even in the "raw" files.
 *  - Output goes to --out, which must be outside the repository.
 *
 * Usage (from backend/):
 *   node scripts/probe-cloud.js --integration <id|name> --out <dir> [--get <path>]... [--no-builtin]
 *   node scripts/probe-cloud.js --integration <id|name> --out <dir> --no-builtin \
 *     --stream '/sites/{site}/stats/devices' [--stream …] [--seconds 120]
 *   node scripts/probe-cloud.js --reanonymise <dir>
 *     rebuilds an earlier capture's .anon.json copies from its .json files
 *     (no database, no API calls), e.g. after an anonymiser fix
 *
 * `{site}` in a stream channel expands to every site of the org. The stream's
 * messages are written as stream.json / stream.anon.json, each with the
 * milliseconds since the subscribe and `data` parsed when Mist sent a string.
 *
 * For Juniper Mist the built-in set covers every endpoint mist.provider.js
 * reads plus candidates for neighbors and events. For Cisco Meraki it covers
 * every endpoint meraki.provider.js reads: the organization, up to three
 * networks, and one switch, access point and appliance, plus the firmware
 * upgrade reads (org history, per device, per network), each switch's port
 * statuses, the switch event log, org device statuses and a redirect check,
 * which the provider doesn't make yet (paths are relative to
 * the API base, e.g. --get /organizations). For Aruba Central there is no
 * built-in set; pass --get paths. Each reply is written twice:
 *   <name>.json       secrets redacted, identifiers kept (for comparing by eye)
 *   <name>.anon.json  identifiers anonymised too (serials, MACs, ids, names,
 *                     emails, user names, public IPs, locations), ready to become
 *                     a fixture; its file name is anonymised the same way
 * `_summary.json` lists every call; `_summary.anon.json` is the copy to send.
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');

const { connectDatabase, disconnectDatabase, getPrisma } = require('../src/config/database');
const { connectRedis, disconnectRedis } = require('../src/config/redis');
const CloudProviderFactory = require('../src/services/cloud-providers/cloud-provider-factory');
const { redactConfigSecrets } = require('../src/utils/config-redact');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function parseArgs(argv) {
  const args = { gets: [], streams: [], seconds: 120, builtin: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--integration') args.integration = argv[++i];
    else if (arg === '--out') args.out = argv[++i];
    else if (arg === '--get') args.gets.push(argv[++i]);
    else if (arg === '--no-builtin') args.builtin = false;
    else if (arg === '--stream') args.streams.push(argv[++i]);
    else if (arg === '--seconds') args.seconds = Number(argv[++i]);
    else if (arg === '--reanonymise') args.reanonymise = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (args.reanonymise) {
    args.reanonymise = path.resolve(args.reanonymise);
    return args;
  }
  if (!args.integration || !args.out) {
    throw new Error('Usage: probe-cloud.js --integration <id|name> --out <dir> [--get <path>]... [--no-builtin]');
  }
  const out = path.resolve(args.out);
  if (out === REPO_ROOT || out.startsWith(REPO_ROOT + path.sep)) {
    throw new Error(`--out must be outside the repository (${REPO_ROOT})`);
  }
  args.out = out;
  return args;
}

// ---------------------------------------------------------------------------
// Anonymisation: consistent replacements, so relations between replies
// (inventory mac ↔ stats mac, site_id ↔ sites[].id) survive.
// ---------------------------------------------------------------------------
const SERIAL_KEY = /serial(number|_number)?$/;

class Anonymiser {
  constructor() {
    this.maps = new Map();
    this.literals = new Map();
    this.embedded = new Map();
  }

  /** Replace this exact string wherever it appears as a value (org or tenant names). */
  addLiteral(value, replacement) {
    if (value) this.literals.set(value, replacement);
  }

  /** Replace this string also inside other strings (an org id inside API paths). */
  addEmbedded(value, replacement) {
    if (value) {
      this.embedded.set(String(value), replacement);
      this.literals.set(String(value), replacement);
    }
  }

  /**
   * A name someone typed (device, network): replaced also inside other text,
   * e.g. a neighbor's LLDP system name "Meraki MR44 - <name>". Short names
   * would hit unrelated text, so they are replaced only as whole values.
   */
  addName(value, replacement) {
    if (!value) return;
    if (String(value).length >= 4) this.addEmbedded(value, replacement);
    else this.addLiteral(value, replacement);
  }

  /** Meraki's numeric ids (alerts, upgrades, rules, topology nodes) start with the org's id prefix. */
  bigId(value) {
    return this.replace('big-id', String(value), (n) => `9${String(n).padStart(14, '0')}`);
  }

  replace(kind, value, make) {
    if (!this.maps.has(kind)) this.maps.set(kind, new Map());
    const map = this.maps.get(kind);
    if (!map.has(value)) map.set(value, make(map.size + 1));
    return map.get(value);
  }

  mac(value) {
    const bare = value.replace(/[^0-9a-f]/gi, '').toLowerCase();
    const fake = this.replace('mac', bare, (n) => `5c5b35${n.toString(16).padStart(6, '0')}`);
    if (value.includes(':')) return fake.match(/../g).join(':');
    if (value.includes('-')) return fake.match(/../g).join('-');
    return value === value.toUpperCase() ? fake.toUpperCase() : fake;
  }

  uuid(value) {
    // Mist device ids embed the MAC (00000000-0000-0000-1000-<mac>); keep that link.
    const deviceId = value.match(/^00000000-0000-0000-1000-([0-9a-f]{12})$/i);
    if (deviceId) return `00000000-0000-0000-1000-${this.mac(deviceId[1])}`;
    return this.replace('uuid', value.toLowerCase(), (n) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`);
  }

  ip(value) {
    // Private ranges and subnet masks say nothing about who this is.
    const private_ = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|255\.|0\.)/.test(value);
    return private_ ? value : this.replace('ip', value, (n) => `203.0.113.${n}`);
  }

  serial(value) {
    if (!value) return value; // an empty serial is no identifier (and "" is also a map key)
    return this.replace('serial', value, (n) => `SN${String(n).padStart(6, '0')}`);
  }

  /**
   * First pass over every reply: learn the serials, so a serial referenced
   * under another key (Central topology links' `from`/`to`) maps the same way.
   */
  learn(node, key = '') {
    if (Array.isArray(node)) node.forEach((item) => this.learn(item, key));
    else if (node && typeof node === 'object') Object.entries(node).forEach(([k, v]) => this.learn(v, k));
    else if (typeof node === 'string' && SERIAL_KEY.test(key.toLowerCase())) this.serial(node);
  }

  /** A learnt serial, a derived id (`<serial>_<n>`, Central WAN uplinks) or Central's `tpd_<mac>`. */
  knownSerial(value) {
    const serials = this.maps.get('serial');
    if (!value) return null;
    if (serials?.has(value)) return serials.get(value);
    const derived = value.match(/^(.+)_(\d+)$/);
    if (derived && serials?.has(derived[1])) return `${serials.get(derived[1])}_${derived[2]}`;
    const tpd = value.match(/^tpd_([0-9a-f]{12})$/i);
    return tpd ? `tpd_${this.mac(tpd[1])}` : null;
  }

  string(key, value) {
    const k = key.toLowerCase();
    if (this.literals.has(value)) return this.literals.get(value);
    if (SERIAL_KEY.test(k)) return this.serial(value);
    const known = this.knownSerial(value);
    if (known) return known;
    if (/^\d{15,20}$/.test(value) || (/^(derivedid|nodeid)$/.test(k) && /^\d+$/.test(value))) return this.bigId(value);
    if (/email/.test(k)) return this.replace('email', value, (n) => `user${n}@example.com`);
    // An 802.1X or client user name is often a person (Meraki `user`, Central `userName`).
    if (/^(user|username|user_name)$/.test(k)) return this.replace('user', value, (n) => `user${n}`);
    if (/^(address|latlng|lat|lng|street|city|zip|postal)/.test(k)) return '[anonymised]';
    // Purchase orders identify the buyer; a dynamic DNS prefix is a public host name (Meraki MX).
    if (k === 'ordernumber') return this.replace('order', value, (n) => `ORDER${n}`);
    if (k === 'prefix' && !/^[0-9a-f.:/]+$/i.test(value)) return '[anonymised]';
    if (/^(org_name|orgname)$/.test(k)) return this.replace('org', value, (n) => `Org ${n}`);
    // Meraki: dashboard links name the org's shard and ids; enrollment strings are per network.
    if (/^(url|networkurl|enrollmentstring)$/.test(k)) return '[anonymised]';
    if (/^(first_name|last_name|magic)$/.test(k) || /uid_(namespace|instance)$/.test(k)) return '[anonymised]';
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return this.uuid(value);
    // Bare 12-hex strings are MACs in these APIs (Mist even keys stats `_id` by one).
    if (/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(value) || /^[0-9a-f]{12}$/i.test(value)) return this.mac(value);
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return this.ip(value);
    // IPv6 other than link-local: a ULA or global prefix is the site's own.
    if (/^[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}$/i.test(value) && /[0-9a-f]/i.test(value) && !/^fe80:/i.test(value)) {
      return this.replace('ip6', value.toLowerCase(), (n) => `2001:db8::${n.toString(16)}`);
    }
    // IPv6 link-local addresses embed the MAC (EUI-64), also inside lists like "a/24,fe80::.../64",
    // and ids are embedded in paths (stream channels: /sites/<site id>/stats/devices).
    return this.text(value.replace(/fe80:[0-9a-f:]+/gi, 'fe80::1'));
  }

  /**
   * Identifiers inside free text (API paths, file names): UUIDs, Meraki
   * network/template ids (L_/N_ + digits) and serials (Qxxx-xxxx-xxxx),
   * serials learnt from the replies, and the embedded literals.
   */
  text(value) {
    let out = String(value)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (id) => this.uuid(id))
      .replace(/\b[LN]_\d{5,}\b/g, (id) => this.replace('meraki-network', id, (n) => `${id[0]}_${String(n).padStart(6, '0')}`))
      .replace(/\bQ[0-9A-Z]{3}-[0-9A-Z]{4}-[0-9A-Z]{4}\b/g, (serial) => this.serial(serial));
    for (const serial of this.maps.get('serial')?.keys() || []) {
      if (serial.length >= 6 && out.includes(serial)) out = out.split(serial).join(this.serial(serial));
    }
    // Longest first, so a name containing another name is replaced whole.
    const embedded = [...this.embedded].sort(([a], [b]) => b.length - a.length);
    for (const [from, to] of embedded) out = out.split(from).join(to);
    // Numeric ids inside text (topology "unknown-<id>-1"), after the org id
    // (an embedded literal) has had its own replacement.
    return out.replace(/\b\d{15,20}\b/g, (id) => this.bigId(id));
  }

  walk(node, key = '') {
    if (Array.isArray(node)) return node.map((item) => this.walk(item, key));
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        // Keys can be ids or MACs too (e.g. maps keyed by device MAC).
        const newKey = typeof k === 'string' ? this.string('', k) : k;
        out[newKey] = this.walk(v, k);
      }
      return out;
    }
    if (typeof node === 'string') return this.string(key, node);
    if (typeof node === 'number' && /^(lat|lng|latitude|longitude)$/i.test(key)) return 0;
    if (Number.isSafeInteger(node) && ((node >= 1e14 && /id$/i.test(key)) || /^(derivedId|nodeId)$/i.test(key))) {
      return Number(this.bigId(String(node)));
    }
    return node;
  }
}

// ---------------------------------------------------------------------------
// GET-only transport over the provider's own authenticated request helper.
// ---------------------------------------------------------------------------
async function get(provider, endpoint, params = {}) {
  if (typeof provider.request === 'function') return provider.request('GET', endpoint, { params, context: 'probe' });
  if (typeof provider.makeRequest === 'function') return provider.makeRequest('GET', endpoint, { params, context: 'probe' });
  throw new Error(`${provider.label} has no request helper`);
}

/** The Mist calls the provider makes, plus candidates for later features. */
async function mistPlan(provider, probe, anonymiser) {
  const org = provider.orgId;
  const self = await probe('self', '/api/v1/self');
  for (const privilege of self?.privileges || []) anonymiser.addLiteral(privilege.name, 'Org 1');
  const orgRecord = await probe('org', `/api/v1/orgs/${org}`);
  anonymiser.addLiteral(orgRecord?.name, 'Org 1');
  await probe('org-setting', `/api/v1/orgs/${org}/setting`);
  const sites = await probe('sites', `/api/v1/orgs/${org}/sites`, { limit: 1000, page: 1 });
  const inventory = await probe('inventory', `/api/v1/orgs/${org}/inventory`, { limit: 1000, page: 1 });
  await probe('inventory-vc', `/api/v1/orgs/${org}/inventory`, { limit: 1000, page: 1, vc: true });
  await probe('stats-devices', `/api/v1/orgs/${org}/stats/devices`, { type: 'all', limit: 1000, page: 1 });
  await probe('stats-devices-allfields', `/api/v1/orgs/${org}/stats/devices`, { type: 'all', fields: '*', limit: 1000, page: 1 });
  await probe('stats-ports-search', `/api/v1/orgs/${org}/stats/ports/search`, { limit: 100 });
  await probe('devices-search', `/api/v1/orgs/${org}/devices/search`, { limit: 100 });
  await probe('device-events-search', `/api/v1/orgs/${org}/devices/events/search`, { limit: 50, duration: '7d' });
  for (const section of ['wlans', 'templates', 'rftemplates', 'deviceprofiles', 'networktemplates', 'sitetemplates', 'gatewaytemplates']) {
    await probe(`org-${section}`, `/api/v1/orgs/${org}/${section}`, { limit: 1000, page: 1 });
  }

  for (const site of Array.isArray(sites) ? sites : []) {
    const s = site.id;
    await probe(`site-${s}`, `/api/v1/sites/${s}`);
    await probe(`site-${s}-setting`, `/api/v1/sites/${s}/setting`);
    await probe(`site-${s}-wlans`, `/api/v1/sites/${s}/wlans`, { limit: 1000, page: 1 });
    await probe(`site-${s}-stats-devices`, `/api/v1/sites/${s}/stats/devices`, { type: 'all' });
  }

  const items = Array.isArray(inventory) ? inventory : (inventory?.results || []);
  for (const item of items) {
    if (!item.site_id || !item.id) continue;
    await probe(`device-${item.serial}-config`, `/api/v1/sites/${item.site_id}/devices/${item.id}`);
    await probe(`device-${item.serial}-stats`, `/api/v1/sites/${item.site_id}/stats/devices/${item.id}`);
  }
}

/** Subscribe to Mist stream channels for `seconds`; resolves with every message received. */
/**
 * The Meraki calls the provider makes: first page of each list, the scope
 * sections of the organization and up to three networks, and the settings of
 * one device per product type. Names people typed (organization, networks,
 * devices, clients, SSIDs) are replaced in the .anon.json copies.
 */
async function merakiPlan(provider, probe, anonymiser) {
  const { SECTIONS } = require('../src/services/cloud-providers/meraki.provider');
  const org = provider.orgPath;
  const list = (data) => (Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []));

  anonymiser.addEmbedded(provider.orgId, '100001');
  await probe('organizations', '/organizations');
  await probe('identity', '/administered/identities/me');
  await probe('org', org);
  const networks = list(await probe('networks', `${org}/networks`, { perPage: 1000 }));
  await probe('inventory-devices', `${org}/inventory/devices`, { perPage: 1000 });
  const devices = list(await probe('devices', `${org}/devices`, { perPage: 1000 }));
  await probe('devices-availabilities', `${org}/devices/availabilities`, { perPage: 1000 });
  await probe('switch-ports-discovery', `${org}/switch/ports/topology/discovery/byDevice`, { perPage: 20 });
  await probe('switch-ports-bySwitch', `${org}/switch/ports/bySwitch`, { perPage: 50 });
  await probe('switch-ports-statuses', `${org}/switch/ports/statuses/bySwitch`, { perPage: 20 });
  // Candidates (not read by the provider yet): a last-reported time per device,
  // and each switch's own port status read (PoE draw, LLDP/CDP, STP per port).
  await probe('devices-statuses', `${org}/devices/statuses`, { perPage: 1000 });
  const switches = devices.filter((d) => d?.productType === 'switch').slice(0, 5);
  for (const [index, sw] of switches.entries()) {
    await probe(`switch-${index + 1}-ports-statuses`, `/devices/${sw.serial}/switch/ports/statuses`);
  }
  await probe('alerts-active', `${org}/assurance/alerts`, { active: true, perPage: 300 });
  await probe('alerts-resolved', `${org}/assurance/alerts`, {
    active: false, resolved: true, perPage: 300, tsStart: new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString(),
  });
  // Does the API host redirect to a shard? Status and Location host only.
  await probe('redirect-check', '/organizations', {}, { getter: () => merakiRedirectCheck(provider) });
  await probe('alert-types', `${org}/assurance/alerts/taxonomy/types`);
  // Firmware: not read by the provider yet; captured so the feature is built on the real shape.
  await probe('firmware-upgrades', `${org}/firmware/upgrades`, { perPage: 50 });
  await probe('firmware-upgrades-byDevice', `${org}/firmware/upgrades/byDevice`, { perPage: 50 });
  for (const [key, { path: section }] of Object.entries(SECTIONS.ORG_SECTIONS)) await probe(`org-${key}`, `${org}/${section}`);

  // Up to three networks, those with switches first (Port Identity's wired clients).
  const hasSwitch = (n) => (n?.productTypes || []).includes('switch');
  const picked = [...networks].sort((a, b) => Number(hasSwitch(b)) - Number(hasSwitch(a))).slice(0, 3);
  for (const [index, network] of picked.entries()) {
    const base = `/networks/${network.id}`;
    const name = `network-${index + 1}`;
    await probe(name, base);
    const sections = { ...SECTIONS.NETWORK_SECTIONS.all };
    for (const type of network.productTypes || []) Object.assign(sections, SECTIONS.NETWORK_SECTIONS[type] || {});
    let ssids = [];
    for (const [key, section] of Object.entries(sections)) {
      const data = await probe(`${name}-${key}`, `${base}/${section}`);
      if (key === 'wirelessSsids') ssids = list(data);
    }
    const enabled = ssids.find((ssid) => ssid?.enabled);
    if (enabled) {
      for (const [key, section] of Object.entries(SECTIONS.SSID_SECTIONS)) {
        await probe(`${name}-ssid${enabled.number}-${key}`, `${base}/wireless/ssids/${enabled.number}/${section}`);
      }
    }
    await probe(`${name}-linkLayer`, `${base}/topology/linkLayer`);
    await probe(`${name}-firmwareUpgrades`, `${base}/firmwareUpgrades`);
    await probe(`${name}-clients`, `${base}/clients`, { perPage: 10, timespan: 86400 });
    // The read Port Identity makes (meraki.provider.js listWiredClients).
    if (hasSwitch(network)) {
      await probe(`${name}-clients-wired`, `${base}/clients`, { perPage: 50, timespan: 3600, recentDeviceConnections: ['Wired'] });
      // The switch event log (port, STP, PoE events): a candidate history source.
      await probe(`${name}-events-switch`, `${base}/events`, { productType: 'switch', perPage: 100 });
      await probe(`${name}-eventTypes`, `${base}/events/eventTypes`);
    }
  }

  for (const productType of ['switch', 'wireless', 'appliance']) {
    const device = devices.find((d) => d.productType === productType);
    if (!device) continue;
    const base = `/devices/${device.serial}`;
    await probe(`device-${productType}`, base);
    for (const [key, section] of Object.entries({ ...SECTIONS.DEVICE_SECTIONS.all, ...SECTIONS.DEVICE_SECTIONS[productType] })) {
      await probe(`device-${productType}-${key}`, `${base}/${section}`);
    }
    await probe(`device-${productType}-lldpCdp`, `${base}/lldpCdp`);
  }
}

/**
 * One GET of /organizations with redirects off: does the configured API host
 * answer itself or send the client to a shard? Returns only the status and the
 * redirect's host (no body, no query, no key). GET only, like every probe call.
 */
async function merakiRedirectCheck(provider) {
  const axios = require('axios');
  const response = await axios({
    method: 'GET',
    url: `${provider.baseUrl}/organizations`,
    headers: { Authorization: `Bearer ${provider.integration.credentials.apiKey}`, Accept: 'application/json' },
    timeout: 30000,
    maxRedirects: 0,
    validateStatus: () => true,
  });
  const location = response.headers?.location;
  return {
    apiHost: new URL(provider.baseUrl).hostname,
    status: response.status,
    redirected: response.status >= 300 && response.status < 400,
    locationHost: location ? new URL(location, provider.baseUrl).hostname : null,
  };
}

/**
 * Names people typed in a Meraki capture, learnt from the replies by file
 * name, so the same pass works on a live run and on --reanonymise (no API
 * calls). Organization, admin, networks and devices are replaced also inside
 * other text (a neighbor's LLDP "Meraki MR44 - <device name>"); SSIDs, client
 * descriptions and switch port names only as whole values.
 * @param {{file: string, data: *}[]} captured
 */
function merakiNames(anonymiser, captured) {
  const list = (data) => (Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []));
  const byFile = new Map(captured.map(({ file, data }) => [file, data]));
  const files = (re) => captured.filter(({ file }) => re.test(file)).map(({ data }) => data);

  if (byFile.get('org')?.id) anonymiser.addEmbedded(String(byFile.get('org').id), '100001');
  anonymiser.addName(byFile.get('org')?.name, 'Org 1');
  // Licensing details ("customer number") identify the customer.
  for (const detail of byFile.get('org')?.management?.details || []) anonymiser.addLiteral(detail?.value, '[anonymised]');
  list(byFile.get('organizations')).forEach((o, i) => anonymiser.addName(o?.name, `Org ${i + 1}`));
  anonymiser.addName(byFile.get('identity')?.name, 'Admin 1');
  list(byFile.get('networks')).forEach((n, i) => anonymiser.addName(n?.name, `Network ${i + 1}`));
  // Every device the org lists, under one number per serial whichever list names it.
  const deviceNumbers = new Map();
  for (const file of ['devices', 'inventory-devices', 'devices-availabilities']) {
    for (const d of list(byFile.get(file))) {
      if (!d?.serial) continue;
      if (!deviceNumbers.has(d.serial)) deviceNumbers.set(d.serial, deviceNumbers.size + 1);
      const n = deviceNumbers.get(d.serial);
      anonymiser.addName(d.name, `Device ${n}`);
      anonymiser.addLiteral(d.address, 'Address');
      anonymiser.addLiteral(d.notes, 'Notes');
    }
  }
  for (const data of files(/^network-\d+-wirelessSsids$/)) {
    list(data).forEach((ssid) => anonymiser.addLiteral(ssid?.name, `SSID ${ssid?.number}`));
  }
  let client = 0;
  for (const data of files(/^network-\d+-clients(-wired)?$/)) {
    list(data).forEach((c) => anonymiser.addLiteral(c?.description, `Client ${++client}`));
  }
  // The event log names clients by their description too.
  for (const data of files(/^network-\d+-events-switch$/)) {
    (data?.events || []).forEach((e) => anonymiser.addLiteral(e?.clientDescription, `Client ${++client}`));
  }
  // Group policy names are often people ("john", "kids").
  let policy = 0;
  for (const data of files(/^network-\d+-groupPolicies$/)) list(data).forEach((g) => anonymiser.addLiteral(g?.name, `Group policy ${++policy}`));
  // Switch port names are typed too ("Uplink to <upstream switch>").
  let port = 0;
  const portName = (p) => anonymiser.addLiteral(p?.name, `Port name ${++port}`);
  for (const sw of list(byFile.get('switch-ports-bySwitch'))) (sw?.ports || []).forEach(portName);
  for (const data of files(/^device-switch-switchPorts$/)) list(data).forEach(portName);
  // Neighbors that aren't the org's own devices announce typed host names over
  // LLDP/CDP (an upstream router, another vendor's switch). Meraki's own carry
  // "Meraki <model> - <device name>", which the device names above cover.
  const neighbors = new Map();
  const neighbor = (value) => {
    if (typeof value !== 'string' || !value.trim() || /^Meraki /.test(value) || /^[0-9a-f]{12}$/i.test(value)) return;
    if (!neighbors.has(value)) neighbors.set(value, `Neighbor ${neighbors.size + 1}`);
  };
  const walk = (node) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== 'object') return;
    if (node.systemName) neighbor(node.systemName); // per-switch port statuses, /lldpCdp
    if (node.deviceId) neighbor(node.deviceId); // CDP
    if (node.name === 'System name' || node.name === 'Device ID') neighbor(node.value); // discovery TLVs
    Object.values(node).forEach(walk);
  };
  for (const { file, data } of captured) {
    if (/ports-discovery|lldpCdp|ports-statuses|linkLayer/.test(file)) walk(data);
  }
  for (const [value, replacement] of neighbors) anonymiser.addName(value, replacement);
}

/** Write the .anon.json copies and the anonymised summary of a capture. */
function writeAnonymised(dir, anonymiser, captured, summary) {
  for (const { data } of captured) anonymiser.learn(data);
  for (const { file, data } of captured) {
    const anonFile = anonymiser.text(file).replace(/[^A-Za-z0-9._-]/g, '_');
    fs.writeFileSync(path.join(dir, `${anonFile}.anon.json`), `${JSON.stringify(anonymiser.walk(data), null, 2)}\n`);
  }
  const anonSummary = summary.map((entry) => ({
    ...entry,
    name: anonymiser.text(entry.name),
    endpoint: anonymiser.text(entry.endpoint || ''),
    ...(entry.error && { error: anonymiser.text(entry.error) }),
  }));
  fs.writeFileSync(path.join(dir, '_summary.anon.json'), `${JSON.stringify(anonSummary, null, 2)}\n`);
}

/**
 * --reanonymise <dir>: rebuild the .anon.json copies of an earlier capture
 * from its plain .json files, with no database or API access. The old copies
 * are removed first (their names may change).
 */
function reanonymise(dir) {
  const plain = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.anon.json') && !f.startsWith('_'));
  if (!plain.length) throw new Error(`No capture in ${dir}`);
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.anon.json')) fs.unlinkSync(path.join(dir, f));
  const captured = plain.map((f) => ({ file: f.replace(/\.json$/, ''), data: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }));
  const summaryFile = path.join(dir, '_summary.json');
  const summary = fs.existsSync(summaryFile) ? JSON.parse(fs.readFileSync(summaryFile, 'utf8')) : [];
  const anonymiser = new Anonymiser();
  const meraki = captured.some(({ file }) => file === 'devices-availabilities') || summary.some((s) => /^\/organizations\b/.test(s.endpoint || ''));
  if (meraki) merakiNames(anonymiser, captured);
  writeAnonymised(dir, anonymiser, captured, summary);
  console.log(`Re-anonymised ${captured.length} replies in ${dir}${meraki ? ' (Meraki names)' : ''}`);
}

async function mistStream(provider, channels, seconds) {
  const WebSocket = require('ws');
  if (!provider.streamUrl) throw new Error(`${provider.label} has no stream URL (base URL ${provider.integration.baseUrl})`);
  console.log(`Streaming ${provider.streamUrl} for ${seconds}s:`);
  const messages = [];
  const started = Date.now();
  const ws = new WebSocket(provider.streamUrl, { headers: provider.streamHeaders(), handshakeTimeout: 15000 });
  await new Promise((resolve, reject) => {
    ws.on('unexpected-response', (_req, res) => reject(new Error(`stream upgrade refused (${res.statusCode})`)));
    ws.on('error', reject);
    ws.on('open', () => {
      for (const channel of channels) {
        console.log(`  subscribe ${channel}`);
        ws.send(JSON.stringify({ subscribe: channel }));
      }
      setTimeout(() => ws.close(1000), seconds * 1000);
    });
    ws.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        message = { unparsed: raw.toString().slice(0, 2000) };
      }
      if (typeof message.data === 'string') {
        try {
          message = { ...message, data: JSON.parse(message.data), dataWasString: true };
        } catch { /* keep the string */ }
      }
      messages.push({ ms: Date.now() - started, ...message });
      console.log(`  +${Date.now() - started}ms ${message.event || '?'} ${message.channel || ''}`);
    });
    ws.on('close', (code, reason) => {
      console.log(`  closed ${code} ${reason || ''}`);
      resolve();
    });
  });
  return messages;
}

async function findIntegration(ref) {
  const prisma = getPrisma();
  const byId = await prisma.cloudIntegration.findUnique({ where: { id: ref } }).catch(() => null);
  if (byId) return byId;
  const byName = await prisma.cloudIntegration.findMany({ where: { name: ref } });
  if (byName.length === 1) return byName[0];
  throw new Error(byName.length ? `Several integrations are named "${ref}"; pass the id` : `No integration "${ref}"`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.reanonymise) {
    reanonymise(args.reanonymise);
    return;
  }
  await connectDatabase();
  await connectRedis().catch(() => {}); // Central's token cache; Mist doesn't need it

  const integration = await findIntegration(args.integration);
  const provider = CloudProviderFactory.instantiate(integration);
  fs.mkdirSync(args.out, { recursive: true });
  const anonymiser = new Anonymiser();
  anonymiser.addLiteral(integration.name, 'Integration 1');
  const summary = [];
  const captured = [];

  const probe = async (name, endpoint, params = {}, { getter } = {}) => {
    const file = name.replace(/[^A-Za-z0-9._-]/g, '_');
    try {
      const data = redactConfigSecrets(await (getter ? getter() : get(provider, endpoint, params)));
      fs.writeFileSync(path.join(args.out, `${file}.json`), `${JSON.stringify(data, null, 2)}\n`);
      captured.push({ file, data }); // anonymised at the end, once every literal is known
      const size = Array.isArray(data) ? `${data.length} items` : (Array.isArray(data?.results) ? `${data.results.length} results` : 'object');
      summary.push({ name, endpoint, ok: true, size });
      console.log(`  ok    ${endpoint}  (${size})`);
      return data;
    } catch (error) {
      summary.push({ name, endpoint, ok: false, status: error.statusCode || null, error: error.message });
      console.log(`  FAIL  ${endpoint}  ${error.statusCode || ''} ${error.message}`);
      return null;
    }
  };

  console.log(`Probing ${provider.label} at ${integration.baseUrl} (GET only)`);
  if (args.builtin && integration.provider === 'juniper_mist') await mistPlan(provider, probe, anonymiser);
  if (args.builtin && integration.provider === 'cisco_meraki') await merakiPlan(provider, probe, anonymiser);
  for (const endpoint of args.gets) {
    const [pathname, query] = endpoint.split('?');
    await probe(`get-${pathname}`, pathname, Object.fromEntries(new URLSearchParams(query || '')));
  }
  if (args.streams.length) {
    if (integration.provider !== 'juniper_mist') throw new Error('--stream is only for Juniper Mist');
    const sites = await get(provider, `/api/v1/orgs/${provider.orgId}/sites`, { limit: 1000, page: 1 });
    captured.push({ file: 'stream-sites', data: redactConfigSecrets(sites) });
    const channels = args.streams.flatMap((channel) => (channel.includes('{site}')
      ? sites.map((site) => channel.replace('{site}', site.id))
      : [channel]));
    try {
      const messages = redactConfigSecrets(await mistStream(provider, channels, args.seconds));
      fs.writeFileSync(path.join(args.out, 'stream.json'), `${JSON.stringify(messages, null, 2)}\n`);
      captured.push({ file: 'stream', data: messages });
      summary.push({ name: 'stream', endpoint: provider.streamUrl, channels, ok: true, size: `${messages.length} messages` });
    } catch (error) {
      summary.push({ name: 'stream', endpoint: provider.streamUrl, channels, ok: false, error: error.message });
      console.log(`  FAIL  stream  ${error.message}`);
    }
  }

  if (integration.provider === 'cisco_meraki') merakiNames(anonymiser, captured);
  fs.writeFileSync(path.join(args.out, '_summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  writeAnonymised(args.out, anonymiser, captured, summary);
  console.log(`\n${summary.filter((s) => s.ok).length}/${summary.length} succeeded. Output: ${args.out}`);
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDatabase().catch(() => {});
      await disconnectRedis().catch(() => {});
    });
}

module.exports = { Anonymiser, merakiNames, merakiPlan };
