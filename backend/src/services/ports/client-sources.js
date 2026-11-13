'use strict';

/**
 * Port Identity: which sources a client read of a switch would try. Pure;
 * shared by the collector (port-client.service.js), the Ports view and the
 * "Read now" route.
 */

const { resolveTransport } = require('../../utils/transport-router');
const { isCxRestCapable, detectPlatform } = require('../../utils/device-platform');

// Platforms whose client tables a direct transport can read (client-readers.js).
const DEVICE_REST_READERS = new Set(['junos']);
const SSH_READERS = new Set(['aos-s', 'ios-xe', 'junos']);

/**
 * What a client read of this switch would try, in order, and why a source
 * can't be. Sources: `device-rest` (AOS-CX REST, Junos NETCONF), `ssh`
 * (AOS-S, IOS; Junos only when NETCONF is off), `cloud`.
 * @param device         Device row (type, vendor, platform, model, managementMode, ipAddress)
 * @param hasCredential  a device credential is linked
 * @returns {{ supported: boolean, platform: string|null, sources: { source, ready, note }[] }}
 */
function clientSourcePlan(device, { hasCredential = false } = {}) {
  const transports = resolveTransport(device, 'clients');
  const platform = detectPlatform(device) || null;
  if (!transports.length) return { supported: false, platform, sources: [] };
  const unconfigured = !device.ipAddress || !hasCredential ? 'needs an IP address and a linked device credential' : null;
  const sources = [];
  for (const transport of transports) {
    if (transport === 'cloud') {
      sources.push({ source: 'cloud', ready: true, note: null });
      continue;
    }
    const hasReader = transport === 'device-rest'
      ? isCxRestCapable(device) || DEVICE_REST_READERS.has(platform)
      : SSH_READERS.has(platform);
    const note = hasReader ? unconfigured : `no client-table reader for platform "${platform || 'unknown'}" yet`;
    sources.push({ source: transport, ready: !note, note });
  }
  return { supported: true, platform, sources };
}

module.exports = { clientSourcePlan };
