/**
 * Network tools: how devices connect. Data class `network`, every role.
 */
const topologyService = require('../../topology/topology.service');
const { defineTool } = require('./registry');
const { DEVICE_ARG, resolveDevice } = require('./helpers');

defineTool({
  name: 'device_neighbors',
  title: 'Device neighbors',
  description: 'What a device sees on each port over LLDP/CDP (or its cloud\'s topology): the neighbor\'s name, port, '
    + 'management address and capabilities, and the NetHelper device it is when known. Inactive links are ones the last '
    + 'successful collection no longer saw.',
  dataClass: 'network',
  minRole: 'viewer',
  inputSchema: {
    type: 'object',
    properties: {
      device: DEVICE_ARG,
      includeInactive: { type: 'boolean', default: false, description: 'Also list links no longer seen (default false)' },
    },
    required: ['device'],
  },
  async run({ device, includeInactive }, { scope }) {
    const row = await resolveDevice(device, scope, { select: { id: true, name: true, ipAddress: true } });
    const { state, links } = await topologyService.getDeviceNeighbors(row.id);
    const shown = links.filter((l) => includeInactive || l.active);
    return {
      device: { id: row.id, name: row.name },
      collection: state
        ? { status: state.status, at: state.collectedAt, lastSuccess: state.lastSuccessAt || null, reason: state.reason || null, source: state.source || null }
        : null,
      neighbors: shown.map((l) => ({
        localPort: l.localPort,
        remoteName: l.remoteSysName || null,
        remotePort: l.remotePortDesc || l.remotePortId,
        remoteAddress: l.remoteMgmtIp || null,
        remoteMac: l.remoteMac || null,
        capabilities: Array.isArray(l.remoteCapabilities) ? l.remoteCapabilities : [],
        source: l.source,
        active: l.active,
        lastSeen: l.lastSeen,
        // A NetHelper device outside the caller's scope stays an LLDP name only.
        device: l.remoteDevice && scope.has(l.remoteDevice.id) ? l.remoteDevice : null,
      })),
    };
  },
});
