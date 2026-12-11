/**
 * Network tools: how devices connect. Data class `network`, every role.
 */
const topologyService = require('../../topology/topology.service');
const portView = require('../../ports/port-view.service');
const watchedDevices = require('../../watched-device.service');
const { getPrisma } = require('../../../config/database');
const { normalizePortName } = require('../../topology/neighbor');
const { defineTool, ToolError } = require('./registry');
const { DEVICE_ARG, resolveDevice } = require('./helpers');
const { blastRadius } = require('./blast-radius');

const MAX_PORTS = 200;
const MAX_LISTED = 50;
const PORT_ARG = { type: 'string', minLength: 1, maxLength: 64, description: 'The port as the switch names it, e.g. 1/1/12, Gi0/3, ge-0/0/4' };
const hasClass = (access, dataClass) => (access.dataClasses || []).includes(dataClass);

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

function readPorts(deviceId, port) {
  return (port ? portView.getPort(deviceId, port) : portView.getPorts(deviceId)).catch((error) => {
    if (error instanceof portView.PortError) {
      throw new ToolError(error.statusCode === 404 ? 'NOT_FOUND' : 'INVALID_ARGUMENTS', error.message);
    }
    throw error;
  });
}

const neighborView = (n, scope) => ({
  name: n.sysName || null,
  port: n.portDesc || n.portId || null,
  mgmtIp: n.mgmtIp || null,
  capabilities: Array.isArray(n.capabilities) ? n.capabilities : [],
  device: n.device && scope.has(n.device.id) ? n.device : null,
});

defineTool({
  name: 'port_details',
  title: 'Port details',
  description: 'A switch\'s ports as NetHelper last read them: link, description, VLANs, PoE, spanning-tree state, '
    + 'LLDP/CDP neighbors, active cloud alarms naming the port, port notes, and what is plugged in. Without `port`, '
    + 'one line per port; with `port`, that port in full. Client MACs, IPs and names need the identity data class '
    + '(otherwise only counts).',
  dataClass: 'network',
  minRole: 'viewer',
  inputSchema: {
    type: 'object',
    properties: {
      device: DEVICE_ARG,
      port: PORT_ARG,
    },
    required: ['device'],
  },
  async run({ device, port }, { scope, access }) {
    const row = await resolveDevice(device, scope, { select: { id: true, name: true, ipAddress: true } });
    const view = await readPorts(row.id, port);
    const identity = hasClass(access, 'identity');
    const collection = {
      lastSuccess: view.lastSuccessAt,
      reads: view.reads.map((r) => ({ source: r.source, at: r.readAt, lastSuccess: r.lastSuccessAt, error: r.error || null })),
    };
    const vlanOf = (p) => p.vlan || null;

    if (!port) {
      const ports = view.ports.slice(0, MAX_PORTS).map((p) => ({
        port: p.label,
        description: p.description,
        linkUp: p.linkUp,
        kind: p.kind,
        uplink: p.uplink || undefined,
        vlan: vlanOf(p),
        ...(p.poe && { poe: p.poe }),
        ...(p.stp && { stp: p.stp }),
        neighbors: p.neighbors.map((n) => n.sysName || n.mgmtIp || n.mac).filter(Boolean),
        clients: p.clients.filter((c) => c.state !== 'gone').length,
        ...(p.note?.label && { noteLabel: p.note.label }),
        ...(p.cloudAlarms.length && { cloudAlarms: p.cloudAlarms.length }),
      }));
      return {
        device: { id: row.id, name: row.name },
        collection,
        ports,
        ...(view.ports.length > MAX_PORTS && { truncated: true }),
      };
    }

    const p = view.port;
    const live = p.clients.filter((c) => c.state !== 'gone');
    return {
      device: { id: row.id, name: row.name },
      collection,
      port: {
        port: p.label,
        description: p.description,
        linkUp: p.linkUp,
        kind: p.kind,
        uplink: p.uplink,
        macCount: p.macCount,
        vlan: vlanOf(p),
        poe: p.poe,
        stp: p.stp,
        neighbors: p.neighbors.map((n) => neighborView(n, scope)),
        cloudAlarms: p.cloudAlarms.map((a) => ({
          name: a.name, severity: a.severity, summary: a.summary, provider: a.provider, raisedAt: a.raisedAt,
        })),
        note: p.note ? {
          label: p.note.label || null,
          location: p.note.location || null,
          kind: p.note.kind || null,
          ...(identity && { owner: p.note.owner || null, notes: p.note.notes || null }),
        } : null,
        ...(identity && p.expected && { expectedMac: p.expected }),
        ...(identity
          ? {
            clients: p.clients.slice(0, MAX_LISTED).map((c) => ({
              mac: c.mac,
              ip: c.ip || null,
              hostname: c.hostname || null,
              username: c.username || null,
              vendor: c.vendor || null,
              vlan: c.vlan ?? null,
              state: c.state,
              lastSeen: c.lastSeen,
              ...(c.state === 'gone' && { goneAt: c.goneAt, goneReason: c.goneReason }),
              ...(c.watched && scope.has(c.watched.id) && { watchedDevice: { id: c.watched.id, name: c.watched.name } }),
            })),
          }
          : { clientsPresent: live.length, clientsGone: p.goneCount }),
      },
      note: 'kind is NetHelper\'s reading of what the port is for (uplink, access, ap, phone, …). Client state: present = '
        + 'in the switch\'s MAC table at the last read, unconfirmed = not confirmed at the last read, gone = left.',
    };
  },
});

defineTool({
  name: 'blast_radius',
  title: 'Blast radius',
  description: 'What loses connectivity if a device, or one of its ports, goes down: the devices and unmanaged '
    + 'neighbors that would have no collected link path left to the gateways (or to `anchor`), and the wired clients '
    + 'and watched devices on them. From the Network Map\'s LLDP/CDP/cloud links, not the forwarding path: links '
    + 'the collection didn\'t see, or routing around the failure, make the real impact smaller.',
  dataClass: 'network',
  minRole: 'viewer',
  inputSchema: {
    type: 'object',
    properties: {
      device: DEVICE_ARG,
      port: { ...PORT_ARG, description: 'Only this port fails (e.g. an uplink), not the whole device' },
      anchor: { ...DEVICE_ARG, description: 'Measure from this device instead of the gateways (e.g. the core switch)' },
    },
    required: ['device'],
  },
  async run({ device, port, anchor }, { scope }) {
    const select = { id: true, name: true, ipAddress: true };
    const row = await resolveDevice(device, scope, { select });
    const anchorRow = anchor ? await resolveDevice(anchor, scope, { select }) : null;
    // Links only: the VLAN edge and STP aren't needed (a blocked link is a
    // backup path, which still counts; clients are counted below).
    const graph = await topologyService.getGraph({ linksOnly: true });
    const nodeId = `device:${row.id}`;
    const result = blastRadius(graph, { nodeId, port, anchors: anchorRow ? [`device:${anchorRow.id}`] : null });
    if (!result.linked) {
      return {
        device: { id: row.id, name: row.name },
        linked: false,
        note: 'The Network Map has no links for this device, so nothing is known to depend on it.',
      };
    }
    if (port && !result.removedLinks) {
      throw new ToolError('NOT_FOUND', `The Network Map has no link on port ${port} of ${row.name}. device_neighbors lists its linked ports.`);
    }

    const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
    const deviceIdOf = (id) => (id.startsWith('device:') ? id.slice('device:'.length) : null);
    const cutDevices = [];
    let outsideScope = 0;
    const unmanaged = [];
    for (const id of result.cutOff) {
      const node = nodes.get(id);
      const deviceId = deviceIdOf(id);
      if (deviceId) {
        if (scope.has(deviceId)) cutDevices.push({ id: deviceId, name: node?.data?.name, type: node?.data?.type });
        else outsideScope += 1;
      } else if (node?.kind === 'ghost') {
        unmanaged.push({ name: node.data.name || null, guessedType: node.data.guessedType || null });
      }
    }

    // The wired clients that lose service: on every cut-off switch, and on the
    // failing device itself (whole device) or the failing port.
    const prisma = getPrisma();
    const clientWhere = [];
    const cutIds = cutDevices.map((d) => d.id);
    if (cutIds.length) clientWhere.push({ deviceId: { in: cutIds } });
    clientWhere.push(port ? { deviceId: row.id, port: normalizePortName(port) } : { deviceId: row.id });
    const clients = await prisma.portClient.findMany({
      where: { state: { not: 'gone' }, OR: clientWhere },
      select: { mac: true },
      take: 5000,
    });
    const watched = await watchedDevices.watchedByMac(clients.map((c) => c.mac)).catch(() => new Map());
    const watchedHit = [...watched.values()].filter((w) => scope.has(w.id));

    const label = (id) => {
      const d = deviceIdOf(id);
      return d && scope.has(d) ? { id: d, name: nodes.get(id)?.data?.name } : { outsideScope: true };
    };
    return {
      failure: { device: { id: row.id, name: row.name }, ...(port && { port }), linksLost: result.removedLinks },
      measuredFrom: result.basis === 'largest-piece'
        ? 'the largest part of the map left (no gateway on the map, or it is the device that fails)'
        : result.anchors.map(label),
      cutOff: {
        devices: cutDevices.slice(0, MAX_LISTED),
        ...(cutDevices.length > MAX_LISTED && { devicesTruncated: cutDevices.length }),
        ...(outsideScope && { devicesOutsideScope: outsideScope }),
        unmanagedNeighbors: scope.all ? unmanaged.slice(0, MAX_LISTED) : unmanaged.length,
        wiredClients: clients.length,
        watchedDevices: watchedHit.slice(0, MAX_LISTED).map((w) => ({ id: w.id, name: w.name })),
      },
      note: 'Collected links only; not the forwarding path. Wireless clients are not collected.',
    };
  },
});
