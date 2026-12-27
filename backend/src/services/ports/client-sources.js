'use strict';

/**
 * Port Identity: which sources a client read of a switch would try. Pure;
 * shared by the collector (port-client.service.js), the Ports view and the
 * "Read now" route.
 */

const { resolveTransport, sshClientReadsApplies } = require('../../utils/transport-router');
const { isCxRestCapable, detectPlatform } = require('../../utils/device-platform');
const { credentialProblem } = require('../../utils/credential-errors');

// Platforms whose client tables a direct transport can read (client-readers.js).
const DEVICE_REST_READERS = new Set(['junos']);
const SSH_READERS = new Set(['aos-s', 'ios-xe', 'junos']);

const NEEDS = { ip: 'an IP address', credential: 'a linked device credential' };

/**
 * What a client read of this switch would try, in order, and why a source
 * can't be. Sources: `device-rest` (AOS-CX REST, Junos NETCONF), `ssh`
 * (AOS-S, IOS; Junos only when NETCONF is off), `cloud`.
 * @param device         Device row (type, vendor, platform, model, managementMode, ipAddress)
 * @param hasCredential  a device credential is linked
 * @param cloudClients   whether the switch's cloud reports wired clients
 *                       (provider capability `wired-clients`): `{ supported, label }`,
 *                       or null when not known (the cloud source is then tried)
 * `sshOptIn`: { available, enabled } for a cloud-managed switch whose
 * platform has an SSH reader (Device.sshClientReads), else null.
 * A source that only lacks settings lists them in `missing` ('ip',
 * 'credential'); a cloud-managed switch without an IP still lists its direct
 * source, so what it lacks can be said.
 * @returns {{ supported: boolean, platform: string|null, sources: { source, ready, note, missing? }[], sshOptIn }}
 */
function clientSourcePlan(device, { hasCredential = false, cloudClients = null } = {}) {
  // The router drops a cloud-managed switch's direct transports when it has no
  // IP; ask as if it had one, and report the IP as missing below.
  const transports = resolveTransport(device.ipAddress ? device : { ...device, ipAddress: 'none' }, 'clients');
  const platform = detectPlatform(device) || null;
  const applies = sshClientReadsApplies(device) && SSH_READERS.has(platform);
  const sshOptIn = applies ? { available: true, enabled: device.sshClientReads === true } : null;
  if (!transports.length) return { supported: false, platform, sources: [], sshOptIn };
  const missing = [...(device.ipAddress ? [] : ['ip']), ...(hasCredential ? [] : ['credential'])];
  const unconfigured = missing.length ? `needs ${missing.map((m) => NEEDS[m]).join(' and ')}` : null;
  const sources = [];
  for (const transport of transports) {
    if (transport === 'cloud') {
      if (cloudClients && cloudClients.supported === false) {
        sources.push({ source: 'cloud', ready: false, note: `${cloudClients.label || 'its cloud'} doesn't report wired clients` });
      } else {
        sources.push({ source: 'cloud', ready: true, note: null });
      }
      continue;
    }
    const hasReader = transport === 'device-rest'
      ? isCxRestCapable(device) || DEVICE_REST_READERS.has(platform)
      : SSH_READERS.has(platform);
    const note = hasReader ? unconfigured : `no client-table reader for platform "${platform || 'unknown'}" yet`;
    sources.push({ source: transport, ready: !note, note, ...(hasReader && missing.length && { missing }) });
  }
  return { supported: true, platform, sources, sshOptIn };
}

/**
 * Why the switch's own tables can't be read, when that is its IP address or
 * credential (anything else, e.g. a timeout, is null). A missing setting wins
 * over an older stored error.
 * @param plan    clientSourcePlan()
 * @param states  the device's PortReadState rows
 * @returns {null|{ code: 'missing'|'rejected'|'enable-refused'|'incomplete',
 *   missing: string[], at: Date|null, cloudCovers: boolean }}
 *   at: when the switch refused; cloudCovers: its cloud still reports the clients
 */
function accessProblem(plan, states = []) {
  const direct = plan.sources.filter((s) => s.source !== 'cloud');
  const cloudCovers = plan.sources.some((s) => s.source === 'cloud' && s.ready)
    && !states.find((s) => s.source === 'cloud')?.error;
  const unset = direct.find((s) => s.missing);
  if (unset) return { code: 'missing', missing: unset.missing, at: null, cloudCovers };
  // Only the newest direct read counts: a Junos switch may have an older row
  // for the transport it no longer uses.
  const last = states
    .filter((s) => s.readAt && direct.some((d) => d.source === s.source && d.ready))
    .sort((a, b) => new Date(b.readAt) - new Date(a.readAt))[0];
  const code = credentialProblem(last?.error);
  return code ? { code, missing: [], at: last.readAt, cloudCovers } : null;
}

module.exports = { clientSourcePlan, accessProblem };
