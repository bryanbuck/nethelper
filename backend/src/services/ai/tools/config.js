/**
 * Config tools: configuration changes, scrubbed. Data class `config`, operator
 * and up (backup contents are admin/operator only). Off unless an admin grants
 * the class. Content always passes through utils/config-scrub.js, which
 * refuses a format or platform it has no rules for: then the tool says so
 * instead of returning anything.
 */
const { getPrisma } = require('../../../config/database');
const configBackupService = require('../../config-backup.service');
const { scrubConfig } = require('../../../utils/config-scrub');
const { unifiedDiff } = require('../../../utils/config-diff');
const { defineTool, ToolError } = require('./registry');
const { DEVICE_ARG, resolveDevice } = require('./helpers');

const MAX_PATCH_CHARS = 60000;
const SELECT = { id: true, createdAt: true, deviceId: true };

async function backupOf(prisma, deviceId, id, label) {
  const row = await prisma.configBackup.findFirst({ where: { id, deviceId, status: 'success' }, select: SELECT });
  if (!row) throw new ToolError('NOT_FOUND', `No successful backup ${id} of this device (${label})`);
  return row;
}

/** Content of one backup, scrubbed; null when it has no artifact of that kind. */
async function scrubbed(backupId, kind, platform) {
  let found;
  try {
    found = await configBackupService.getBackupContent(backupId, kind);
  } catch (error) {
    if (error.statusCode === 400) return null;
    throw error;
  }
  try {
    const { content, redactions } = scrubConfig({ content: found.content, format: found.artifact.format, platform });
    return { content, redactions, format: found.artifact.format, kind: found.artifact.kind };
  } catch (error) {
    if (error.code === 'CONFIG_SCRUB_UNSUPPORTED') {
      throw new ToolError('UNAVAILABLE', `NetHelper can't remove secrets from this configuration (${error.message}), so it doesn't share it.`);
    }
    throw error;
  }
}

defineTool({
  name: 'config_diff',
  title: 'Configuration change',
  description: 'What changed in a device\'s configuration between two backups, as a unified diff with secrets replaced by '
    + 'fingerprints ([REDACTED hmac:…]; the same fingerprint on both sides means that secret did not change). '
    + 'By default, the newest backup that found a change against the backup before it.',
  dataClass: 'config',
  minRole: 'operator',
  inputSchema: {
    type: 'object',
    properties: {
      device: DEVICE_ARG,
      from: { type: 'string', maxLength: 64, description: 'Backup id of the older side (default: the successful backup before "to")' },
      to: { type: 'string', maxLength: 64, description: 'Backup id of the newer side (default: the newest backup that found a change)' },
      kind: { type: 'string', enum: ['cli', 'structured'], description: 'cli = the CLI text, structured = JSON (default: CLI when both have it)' },
    },
    required: ['device'],
  },
  async run(args, { scope }) {
    const row = await resolveDevice(args.device, scope, { select: { id: true, name: true, platform: true, ipAddress: true } });
    const prisma = getPrisma();
    const to = args.to
      ? await backupOf(prisma, row.id, args.to, 'to')
      : await prisma.configBackup.findFirst({ where: { deviceId: row.id, status: 'success', hasChanges: true }, orderBy: { createdAt: 'desc' }, select: SELECT });
    if (!to) return { device: { id: row.id, name: row.name }, change: null, message: 'No backup of this device has found a change yet.' };
    const from = args.from
      ? await backupOf(prisma, row.id, args.from, 'from')
      : await prisma.configBackup.findFirst({ where: { deviceId: row.id, status: 'success', createdAt: { lt: to.createdAt } }, orderBy: { createdAt: 'desc' }, select: SELECT });
    if (!from) return { device: { id: row.id, name: row.name }, change: null, message: 'There is no earlier successful backup to compare with.' };

    const kinds = args.kind ? [args.kind] : ['cli', 'structured'];
    for (const kind of kinds) {
      const before = await scrubbed(from.id, kind, row.platform);
      const after = before && await scrubbed(to.id, kind, row.platform);
      if (!before || !after) continue;
      const { patch, additions, deletions } = unifiedDiff(
        `${row.name} @ ${from.createdAt.toISOString()}`,
        `${row.name} @ ${to.createdAt.toISOString()}`,
        before.content,
        after.content,
      );
      return {
        device: { id: row.id, name: row.name, platform: row.platform || null },
        from: { id: from.id, at: from.createdAt },
        to: { id: to.id, at: to.createdAt },
        kind,
        format: after.format,
        identical: before.content === after.content,
        additions,
        deletions,
        secretsRemoved: before.redactions + after.redactions,
        patch: patch.length > MAX_PATCH_CHARS ? patch.slice(0, MAX_PATCH_CHARS) : patch,
        truncated: patch.length > MAX_PATCH_CHARS,
      };
    }
    throw new ToolError('NOT_FOUND', args.kind
      ? `Both backups need a ${args.kind === 'cli' ? 'CLI' : 'structured (JSON)'} configuration to compare`
      : 'These backups have no configuration format in common to compare');
  },
});
