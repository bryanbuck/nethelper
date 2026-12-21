/**
 * Identity tools: who and what is plugged in where. Client MACs, IPs,
 * hostnames and usernames are personal data, so this is its own data class
 * (`identity`), every role (the Ports view's fleet search is too).
 */
const net = require('net');
const portView = require('../../ports/port-view.service');
const { getPrisma } = require('../../../config/database');
const { normalizeMac, macVariants } = require('../../../utils/device-key');
const { effectiveStatus } = require('../../../utils/device-status');
const { defineTool, ToolError } = require('./registry');
const { limitArg } = require('./helpers');

defineTool({
  name: 'where_is',
  title: 'Where is…',
  description: 'Find a wired client by MAC (or part of one), IP address, hostname, username, vendor or what its cloud '
    + 'classifies it as (camera, phone, …): the switch and port it was seen on, its VLAN state, and whether it is still '
    + 'there. Also matches port notes (labels, locations, owners). From Port Identity sightings; wireless clients are not collected.',
  dataClass: 'identity',
  minRole: 'viewer',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', minLength: 2, maxLength: 128, description: 'MAC, IP, hostname, username, vendor or a word like "printer"' },
      limit: limitArg(20, 50),
    },
    required: ['query'],
  },
  async run({ query, limit }, { scope }) {
    let found;
    try {
      // Ask for more than the limit: rows outside the scope are dropped after.
      found = await portView.search(query, { limit: scope.all ? limit : Math.min(limit * 4, 200) });
    } catch (error) {
      if (error instanceof portView.PortError) throw new ToolError('INVALID_ARGUMENTS', error.message);
      throw error;
    }
    const clients = found.clients.filter((c) => scope.has(c.device?.id));
    const notes = found.notes.filter((n) => scope.has(n.device?.id));
    return {
      clients: clients.slice(0, limit).map((c) => ({
        switch: c.device,
        port: c.port,
        portLabel: c.portLabel || null,
        mac: c.mac,
        ip: c.ip || null,
        hostname: c.hostname || null,
        username: c.username || null,
        vendor: c.vendor || null,
        cloudProfile: c.profile || null,
        state: c.state,
        lastSeen: c.lastSeen,
        ...(c.state === 'gone' && { goneAt: c.goneAt, goneReason: c.goneReason }),
        // A watched device outside the scope is masked, as port_details does.
        watchedDevice: c.watched
          ? (scope.has(c.watched.id) ? { id: c.watched.id, name: c.watched.name, status: c.watched.status } : { outsideScope: true })
          : null,
      })),
      portNotes: notes.slice(0, limit).map((n) => ({
        switch: n.device, port: n.port, label: n.label || null, location: n.location || null, owner: n.owner || null,
      })),
      truncated: clients.length > limit || notes.length > limit,
      note: 'state: present = in the switch\'s MAC table at the last read; unconfirmed = not confirmed at the last read; gone = left (goneReason says why).',
    };
  },
});

const MAX_SIGHTINGS = 20;

defineTool({
  name: 'who_has_address',
  title: 'Who has this address?',
  description: 'Everything NetHelper already knows about one IP or MAC address: devices in the inventory with it, '
    + 'wired clients Port Identity saw with it (switch, port, when), LLDP/CDP neighbors advertising it, and the latest '
    + 'discovery scan\'s entry. Reads only stored data; nothing is scanned or asked of a cloud. Use it for address '
    + 'conflicts and "what is this IP".',
  dataClass: 'identity',
  minRole: 'viewer',
  inputSchema: {
    type: 'object',
    properties: {
      address: { type: 'string', minLength: 2, maxLength: 64, description: 'An exact IPv4/IPv6 address or MAC address (any common notation)' },
    },
    required: ['address'],
  },
  async run({ address }, { scope }) {
    const text = address.trim();
    const ip = net.isIP(text) ? text : null;
    const mac = ip ? null : normalizeMac(text);
    if (!ip && !mac) throw new ToolError('INVALID_ARGUMENTS', 'address must be an IP address or a MAC address');
    const prisma = getPrisma();
    const macs = mac ? macVariants(mac) : [];
    const inScope = scope.all ? {} : { deviceId: { in: [...scope.deviceIds] } };

    const [devices, sightings, links, scan] = await Promise.all([
      prisma.device.findMany({
        where: {
          AND: [scope.where, ip
            ? { ipAddress: ip }
            : { OR: macs.map((m) => ({ macAddress: { equals: m, mode: 'insensitive' } })) }],
        },
        select: {
          id: true, name: true, type: true, category: true, macAddress: true, ipAddress: true,
          pingStatus: true, checkStatus: true, cloudStatus: true, managementMode: true, cloudIntegrationId: true, cloudIntegration: { select: { name: true } },
        },
        take: 10,
      }),
      prisma.portClient.findMany({
        where: { ...inScope, ...(ip ? { ip } : { mac }) },
        include: { device: { select: { id: true, name: true } } },
        orderBy: { lastSeen: 'desc' },
        take: MAX_SIGHTINGS + 1,
      }),
      prisma.deviceLink.findMany({
        where: {
          ...inScope,
          active: true,
          ...(ip ? { remoteMgmtIp: ip } : { remoteMac: mac }),
        },
        include: { device: { select: { id: true, name: true } } },
        take: 10,
      }),
      // A discovery scan sweeps whole subnets, not the caller's devices: only for an unscoped caller.
      scope.all ? latestScanEntry(prisma, ip, macs) : null,
    ]);

    const present = sightings.filter((s) => s.state !== 'gone');
    const presentMacs = [...new Set(present.map((s) => s.mac))];
    return {
      address: ip || mac,
      kind: ip ? 'ip' : 'mac',
      devices: devices.map((d) => ({
        id: d.id,
        name: d.name,
        type: d.type,
        status: effectiveStatus(d),
        ip: d.ipAddress || null,
        mac: d.macAddress ? normalizeMac(d.macAddress) : null,
        cloud: d.cloudIntegration?.name || null,
      })),
      sightings: sightings.slice(0, MAX_SIGHTINGS).map((s) => ({
        switch: s.device,
        port: s.portLabel || s.port,
        mac: s.mac,
        ip: s.ip || null,
        hostname: s.hostname || null,
        vlan: s.vlan ?? null,
        state: s.state,
        lastSeen: s.lastSeen,
        ...(s.state === 'gone' && { goneAt: s.goneAt, goneReason: s.goneReason }),
      })),
      ...(sightings.length > MAX_SIGHTINGS && { sightingsTruncated: true }),
      ...(ip && presentMacs.length > 1 && {
        conflict: `${presentMacs.length} different MACs are currently seen with ${ip}: ${presentMacs.join(', ')}`,
      }),
      lldpNeighbors: links.map((l) => ({
        seenBy: l.device,
        localPort: l.localPort,
        name: l.remoteSysName || null,
        remotePort: l.remotePortDesc || l.remotePortId,
        mgmtIp: l.remoteMgmtIp || null,
        mac: l.remoteMac || null,
        lastSeen: l.lastSeen,
      })),
      discovery: scope.all ? scan : undefined,
      note: 'sightings: present = in the switch\'s MAC table at the last read, unconfirmed = not confirmed at the last '
        + 'read, gone = left. Wireless clients are not collected.',
    };
  },
});

async function latestScanEntry(prisma, ip, macs) {
  const scanRow = await prisma.discoveryScan.findFirst({
    where: { status: 'completed' },
    orderBy: { completedAt: 'desc' },
    select: { id: true, completedAt: true },
  });
  if (!scanRow) return null;
  const host = await prisma.discoveredDevice.findFirst({
    where: {
      scanId: scanRow.id,
      ...(ip ? { ipAddress: ip } : { OR: macs.map((m) => ({ macAddress: { equals: m, mode: 'insensitive' } })) }),
    },
    select: {
      ipAddress: true, macAddress: true, vendor: true, hostname: true, openPorts: true, suggestedType: true, matchedVendor: true,
    },
  });
  return {
    scannedAt: scanRow.completedAt,
    found: Boolean(host),
    ...(host && {
      ip: host.ipAddress,
      mac: host.macAddress ? normalizeMac(host.macAddress) : null,
      vendor: host.vendor || host.matchedVendor || null,
      hostname: host.hostname || null,
      openPorts: host.openPorts || [],
      suggestedType: host.suggestedType || null,
    }),
  };
}
