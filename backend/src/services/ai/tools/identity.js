/**
 * Identity tools: who and what is plugged in where. Client MACs, IPs,
 * hostnames and usernames are personal data, so this is its own data class
 * (`identity`), every role (the Ports view's fleet search is too).
 */
const portView = require('../../ports/port-view.service');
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
        watchedDevice: c.watched ? { id: c.watched.id, name: c.watched.name, status: c.watched.status } : null,
      })),
      portNotes: notes.slice(0, limit).map((n) => ({
        switch: n.device, port: n.port, label: n.label || null, location: n.location || null, owner: n.owner || null,
      })),
      truncated: clients.length > limit || notes.length > limit,
      note: 'state: present = in the switch\'s MAC table at the last read; unconfirmed = not confirmed at the last read; gone = left (goneReason says why).',
    };
  },
});
