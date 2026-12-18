/**
 * Service check tools (constants/checks.js): what the user's own checks say
 * about destinations (a DNS server, a portal page, a certificate). Read-only.
 * A scoped caller sees only checks on its devices; standalone checks (no
 * device) only without a device scope. Results and greetings come from the
 * targets: untrusted text.
 */
const { getPrisma } = require('../../../config/database');
const { defineTool } = require('./registry');
const { limitArg, compactDevice } = require('./helpers');
const { CHECK_STATUSES, CHECK_TYPE_IDS, CHECK_TYPES } = require('../../../constants/checks');

const EVENTS_PER_CHECK = 5;

defineTool({
  name: 'list_checks',
  title: 'Service checks',
  description: 'The service checks users set up (TCP port, web page, TLS certificate, DNS server, service greeting, NTP server), '
    + 'run from the NetHelper server: status (up, degraded, down, unknown, paused), the last result line, when it last changed, '
    + 'and optionally recent status changes. Filter by status, type, device or text. Use for "is DNS working?", "which services are failing?".',
  dataClass: 'inventory',
  minRole: 'viewer',
  inputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: CHECK_STATUSES, description: 'Only checks with this status' },
      type: { type: 'string', enum: CHECK_TYPE_IDS, description: 'Only this check type' },
      device: { type: 'string', maxLength: 128, description: 'Only checks on the device with this id or exact name' },
      query: { type: 'string', maxLength: 100, description: 'Text to look for in the check name or host' },
      history: { type: 'boolean', default: false, description: `Include each check's last ${EVENTS_PER_CHECK} status changes` },
      limit: limitArg(25, 100),
    },
  },
  async run({
    status, type, device, query, history, limit,
  }, { scope }) {
    const and = [];
    if (!scope.all) and.push({ deviceId: { in: [...scope.deviceIds] } });
    if (status) and.push({ status });
    if (type) and.push({ type });
    if (device) and.push({ OR: [{ deviceId: device }, { device: { name: device } }] });
    if (query) and.push({ OR: [{ name: { contains: query, mode: 'insensitive' } }, { host: { contains: query, mode: 'insensitive' } }] });
    const prisma = getPrisma();
    const where = and.length ? { AND: and } : {};
    const [rows, total] = await Promise.all([
      prisma.serviceCheck.findMany({
        where,
        orderBy: [{ status: 'asc' }, { name: 'asc' }],
        take: limit,
        include: {
          device: { select: { id: true, name: true, type: true, category: true, ipAddress: true } },
          ...(history && { events: { orderBy: { occurredAt: 'desc' }, take: EVENTS_PER_CHECK, select: { status: true, previous: true, message: true, occurredAt: true } } }),
        },
      }),
      prisma.serviceCheck.count({ where }),
    ]);
    return {
      total,
      shown: rows.length,
      checks: rows.map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        typeLabel: CHECK_TYPES[c.type]?.label || c.type,
        target: `${c.host || c.device?.ipAddress || '(no address)'}${c.port ? `:${c.port}` : ''}`,
        device: c.device ? compactDevice(c.device) : null,
        status: c.status,
        enabled: c.enabled,
        lastResult: c.lastResult,
        lastLatencyMs: c.lastLatencyMs,
        lastCheckedAt: c.lastCheckedAt,
        lastChangedAt: c.lastChangedAt,
        intervalSeconds: c.intervalSeconds,
        failuresToDown: c.failuresToDown,
        ...(history && { recentChanges: c.events }),
      })),
      note: 'Checks run from the NetHelper server, so a failure can be a path problem between it and the target.',
    };
  },
});
