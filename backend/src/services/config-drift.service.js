/**
 * Config drift (ROADMAP item 10): each device's newest backup compared with
 * the one a person approved as its baseline. Works from backups NetHelper
 * already has; never contacts a device or a cloud.
 *
 * - A baseline is one artifact kind of one backup: `cli` when that backup has
 *   it, else `structured`. A newer backup without that kind (a Mist-managed EX
 *   while NETCONF fails) is not compared, and the last result stands.
 * - Both sides go through utils/config-normalize.js first.
 * - `no-baseline` and `unknown` are worked out when read, never stored. Unknown:
 *   it has a baseline, but nothing is compared yet, or the compared backup is
 *   older than RECENT_DAYS.
 * - Config text never leaves this file except through diff(), which is for
 *   operators and admins; states, alerts and logs carry counts and dates only.
 */
const fs = require('fs').promises;
const { getPrisma } = require('../config/database');
const { WATCHED_TYPE } = require('../constants/watched-devices');
const { artifactsOf } = require('../utils/config-format');
const { normalizeConfig } = require('../utils/config-normalize');
const { unifiedDiff } = require('../utils/config-diff');
const { mapPool } = require('../utils/pool');
const { backupObstacle, RECENT_DAYS } = require('./reports/config-protection.report');
const alertService = require('./alert.service');
const audit = require('./audit.service');
const logger = require('../utils/logger');

const DRIFT_RULE = 'config.drifted';
const STATES = ['drifted', 'unknown', 'matches', 'no-baseline'];
const DAY_MS = 24 * 3600 * 1000;
// Diffing runs on the event loop: past this, lines are not counted (or shown).
const COUNT_TIMEOUT_MS = 1000;
const DIFF_TIMEOUT_MS = 5000;
// How far back to look for a comparable backup, and for where a drift began.
const LOOKBACK = 60;
const HISTORY_LIMIT = 20;
const BULK_CONCURRENCY = 4;

const ARTIFACTS = { select: { kind: true, format: true, filePath: true, checksum: true, sizeBytes: true } };
const BACKUP_SELECT = {
  id: true, deviceId: true, status: true, createdAt: true, warning: true, format: true, filePath: true, checksum: true, sizeBytes: true, artifacts: ARTIFACTS,
};
const DEVICE_SELECT = {
  id: true, name: true, type: true, vendor: true, model: true, platform: true, location: true, managementMode: true, ipAddress: true,
  apiCredentialId: true, sshConfigBackup: true, firmwareVersion: true, cloudIntegration: { select: { provider: true } },
};
const CURRENT = { replacedAt: null };

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

const subject = (deviceId) => ({ subjectKey: `device:${deviceId}`, deviceId });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const artifactOf = (backup, kind) => artifactsOf(backup).find((a) => a.kind === kind) || null;

async function readNormalized(backup, kind) {
  const artifact = artifactOf(backup, kind);
  return normalizeConfig(await fs.readFile(artifact.filePath, 'utf8'), artifact.format);
}

class ConfigDriftService {
  // --- comparing -----------------------------------------------------------

  /**
   * When the drift the newest comparable backup shows began: walks back to
   * the last backup that matched. A backup whose file can't be read is
   * passed over.
   * @param {object[]} comparable - newest first; [0] is known to differ
   */
  async driftStart(baseline, baselineText, comparable) {
    let since = comparable[0].createdAt;
    const matches = new Map([[artifactOf(comparable[0], baseline.kind).checksum, false]]);
    for (const backup of comparable.slice(1)) {
      if (backup.createdAt <= baseline.backupAt) break;
      const { checksum } = artifactOf(backup, baseline.kind);
      if (!matches.has(checksum)) {
        const text = await readNormalized(backup, baseline.kind).catch(() => null);
        if (text === null) continue;
        matches.set(checksum, text === baselineText);
      }
      if (matches.get(checksum)) break;
      since = backup.createdAt;
    }
    return since;
  }

  /** Compare the device's newest backup with its baseline, store the result and raise or clear the alert. */
  async evaluate(deviceId) {
    const prisma = getPrisma();
    const baseline = await prisma.configBaseline.findFirst({
      where: { deviceId, ...CURRENT },
      include: { backup: { select: BACKUP_SELECT }, device: { select: { name: true } } },
    });
    if (!baseline?.backup) return null;

    const backups = await prisma.configBackup.findMany({
      where: { deviceId, status: 'success' }, orderBy: { createdAt: 'desc' }, take: LOOKBACK, select: BACKUP_SELECT,
    });
    const comparable = backups.filter((b) => artifactOf(b, baseline.kind));
    // At the least, the baseline's own backup is comparable (it may be older than LOOKBACK backups).
    if (!comparable.length) comparable.push(baseline.backup);
    const [compared] = comparable;

    const stored = await prisma.configDriftState.findUnique({ where: { deviceId } });
    const last = stored?.baselineId === baseline.id ? stored : null;

    let baselineText;
    let text;
    try {
      baselineText = await readNormalized(baseline.backup, baseline.kind);
      text = compared.id === baseline.backupId ? baselineText : await readNormalized(compared, baseline.kind);
    } catch (error) {
      // The last result stands, and says the newest backup is not in it.
      if (last) await prisma.configDriftState.update({ where: { deviceId }, data: { reason: 'unreadable' } });
      throw error;
    }

    const drifted = text !== baselineText;
    const counts = drifted ? unifiedDiff('', '', baselineText, text, { timeoutMs: COUNT_TIMEOUT_MS }) : null;
    const data = {
      baselineId: baseline.id,
      state: drifted ? 'drifted' : 'matches',
      reason: backups[0] && backups[0].id !== compared.id ? 'kind-missing' : null,
      backupId: compared.id,
      backupAt: compared.createdAt,
      checkedAt: new Date(),
      driftSince: null,
      linesAdded: counts?.additions ?? null,
      linesRemoved: counts?.deletions ?? null,
    };
    if (drifted) {
      data.driftSince = last?.state === 'drifted' && last.driftSince
        ? last.driftSince
        : await this.driftStart(baseline, baselineText, comparable);
    }
    await prisma.configDriftState.upsert({ where: { deviceId }, create: { deviceId, ...data }, update: data });

    if (drifted) {
      const size = counts ? `${plural(counts.additions, 'line')} added, ${counts.deletions} removed` : 'too many lines to count';
      await alertService.raise(DRIFT_RULE, {
        ...subject(deviceId),
        title: `${baseline.device.name} differs from its approved configuration`,
        message: `The configuration in its backup is not the approved one: ${size} when this was found.`,
        data: { baselineId: baseline.id, backupId: compared.id },
      }, { bump: false });
    } else {
      await alertService.clear(DRIFT_RULE, subject(deviceId));
    }
    return data;
  }

  /** evaluate() for callers whose own work must not fail with it (a backup, a merge). */
  async evaluateSafely(deviceId) {
    try {
      return await this.evaluate(deviceId);
    } catch (error) {
      logger.warn(`Config drift: device ${deviceId} could not be compared with its baseline: ${error.message}`);
      return null;
    }
  }

  // --- baselines -----------------------------------------------------------

  /** Ids of the backups that are a current baseline of these devices: retention and delete leave them alone. */
  async baselineBackupIds(deviceIds) {
    const rows = await getPrisma().configBaseline.findMany({
      where: { deviceId: { in: deviceIds }, ...CURRENT }, select: { backupId: true },
    });
    return new Set(rows.map((r) => r.backupId).filter(Boolean));
  }

  /**
   * Approve one backup as its device's baseline, replacing the current one.
   * @param {{ backupId: string, note?: string, user: { id, name }, req?: object }} input
   * @returns {Promise<{ deviceId: string, kind: string }>}
   */
  async accept({ backupId, note = null, user, req = null }) {
    const prisma = getPrisma();
    const backup = await prisma.configBackup.findUnique({ where: { id: backupId }, select: BACKUP_SELECT });
    if (!backup) throw httpError(404, 'Backup not found');
    const [artifact] = backup.status === 'success' ? artifactsOf(backup) : [];
    if (!artifact) throw httpError(400, 'This backup has no stored configuration to approve');
    const device = await prisma.device.findUnique({ where: { id: backup.deviceId }, select: { id: true } });
    if (!device) throw httpError(409, 'The device this backup belongs to is no longer in the inventory');
    const current = await prisma.configBaseline.findFirst({ where: { deviceId: device.id, ...CURRENT } });
    if (current?.backupId === backup.id) throw httpError(409, 'This backup is already the baseline of its device');
    await fs.access(artifact.filePath).catch(() => {
      throw httpError(409, 'The file of this backup is missing from the backup storage');
    });

    const now = new Date();
    const baseline = await prisma.$transaction(async (tx) => {
      await tx.configBaseline.updateMany({ where: { deviceId: device.id, ...CURRENT }, data: { replacedAt: now } });
      return tx.configBaseline.create({
        data: {
          deviceId: device.id,
          backupId: backup.id,
          backupAt: backup.createdAt,
          kind: artifact.kind,
          note: note?.trim() || null,
          acceptedById: user.id,
          acceptedByName: user.name || null,
          acceptedAt: now,
        },
      });
    }).catch((error) => {
      // The partial unique index: someone else approved one at the same moment.
      if (error.code === 'P2002') throw httpError(409, 'Another baseline was just set for this device. Reload and try again.');
      throw error;
    });
    await audit.record({
      action: 'config-baseline.accepted',
      entity: 'ConfigBaseline',
      entityId: baseline.id,
      userId: user.id,
      changes: { deviceId: device.id, backupId: backup.id, backupAt: backup.createdAt, kind: artifact.kind, replaced: current?.id || null, note: baseline.note },
      req,
    });
    await this.evaluateSafely(device.id);
    return { deviceId: device.id, kind: artifact.kind };
  }

  /**
   * Approve several backups, one per device: the ones the user was shown, not
   * whatever is newest by now. What can't be approved is skipped, with why.
   */
  async acceptMany({ backupIds, note, user, req }) {
    const prisma = getPrisma();
    const ids = [...new Set(backupIds)];
    const rows = await prisma.configBackup.findMany({ where: { id: { in: ids } }, select: { id: true, deviceId: true, deviceName: true } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const seen = new Set();
    const accepted = [];
    const skipped = [];
    await mapPool(ids, BULK_CONCURRENCY, async (backupId) => {
      const row = byId.get(backupId);
      const skip = (reason) => skipped.push({ backupId, deviceId: row?.deviceId || null, deviceName: row?.deviceName || null, reason });
      if (!row) return skip('Backup not found');
      if (seen.has(row.deviceId)) return skip('Another backup of this device was chosen too');
      seen.add(row.deviceId);
      try {
        await this.accept({ backupId, note, user, req });
        return accepted.push({ backupId, deviceId: row.deviceId, deviceName: row.deviceName });
      } catch (error) {
        if (!error.statusCode) logger.warn(`Config drift: baseline ${backupId} not accepted: ${error.message}`);
        return skip(error.statusCode ? error.message : 'It could not be saved');
      }
    });
    return { accepted, skipped };
  }

  /** Stop comparing a device: its baseline becomes history and its alert clears. */
  async remove({ deviceId, user, req = null }) {
    const prisma = getPrisma();
    const current = await prisma.configBaseline.findFirst({ where: { deviceId, ...CURRENT } });
    if (!current) throw httpError(404, 'This device has no baseline');
    await prisma.$transaction([
      prisma.configBaseline.update({ where: { id: current.id }, data: { replacedAt: new Date() } }),
      prisma.configDriftState.deleteMany({ where: { deviceId } }),
    ]);
    await audit.record({
      action: 'config-baseline.removed',
      entity: 'ConfigBaseline',
      entityId: current.id,
      userId: user.id,
      changes: { deviceId, backupId: current.backupId },
      req,
    });
    await alertService.clear(DRIFT_RULE, subject(deviceId));
  }

  /**
   * Device merge, inside its transaction: the acceptance history moves to the
   * kept device, whose own baseline stays current; without one, the newest of
   * the merged devices' does. The caller evaluates the kept device afterwards.
   */
  async mergeDevices(tx, sourceIds, targetId) {
    const current = await tx.configBaseline.findMany({
      where: { deviceId: { in: [targetId, ...sourceIds] }, ...CURRENT },
      orderBy: { acceptedAt: 'desc' },
      select: { id: true, deviceId: true },
    });
    const keep = current.find((b) => b.deviceId === targetId) || current[0];
    const replaced = current.filter((b) => b !== keep).map((b) => b.id);
    if (replaced.length) await tx.configBaseline.updateMany({ where: { id: { in: replaced } }, data: { replacedAt: new Date() } });
    await tx.configBaseline.updateMany({ where: { deviceId: { in: sourceIds } }, data: { deviceId: targetId } });
  }

  // --- reading -------------------------------------------------------------

  /** One device's drift as shown: what is stored, `no-baseline`, or `unknown` and why. */
  describe(device, { baseline, stored, newest }, now = Date.now()) {
    const result = baseline && stored?.baselineId === baseline.id ? stored : null;
    // Not using drift on a device is a choice, not something unknown.
    let state = baseline ? 'unknown' : 'no-baseline';
    let reason = null;
    if (!newest) reason = 'no-backup';
    else if (!baseline) reason = null;
    else if (!result) reason = 'not-compared';
    else if (now - result.backupAt.getTime() > RECENT_DAYS * DAY_MS) reason = 'old';
    else ({ state } = result);
    return {
      device: {
        id: device.id, name: device.name, type: device.type, vendor: device.vendor, model: device.model, platform: device.platform, location: device.location,
      },
      state,
      reason,
      // What to set up before it can be backed up at all, when that is known.
      obstacle: newest ? null : backupObstacle(device),
      baseline: baseline && {
        id: baseline.id,
        backupId: baseline.backupId,
        backupAt: baseline.backupAt,
        kind: baseline.kind,
        note: baseline.note,
        acceptedAt: baseline.acceptedAt,
        acceptedByName: baseline.acceptedByName,
      },
      // The last comparison, also when it is too old to go by.
      last: result && {
        state: result.state,
        backupId: result.backupId,
        backupAt: result.backupAt,
        checkedAt: result.checkedAt,
        driftSince: result.driftSince,
        linesAdded: result.linesAdded,
        linesRemoved: result.linesRemoved,
        // Why a newer backup than this one was not compared.
        skipped: result.reason,
      },
      newestBackup: newest || null,
    };
  }

  async newestBackups(deviceIds) {
    if (!deviceIds.length) return new Map();
    const rows = await getPrisma().$queryRaw`
      SELECT DISTINCT ON (b."deviceId") b."deviceId", b."id", b."createdAt", b."warning"
      FROM "ConfigBackup" b
      WHERE b."deviceId" = ANY(${deviceIds}::text[]) AND b."status" = 'success'
      ORDER BY b."deviceId", b."createdAt" DESC`;
    return new Map(rows.map(({ deviceId, ...backup }) => [deviceId, backup]));
  }

  /**
   * Every device that has, or could have, a config backup of its own. Watched
   * devices and those whose platform keeps no per-device config (a Mist AP)
   * are left out and counted.
   */
  async list() {
    const prisma = getPrisma();
    const devices = await prisma.device.findMany({
      where: { type: { not: WATCHED_TYPE } }, orderBy: { name: 'asc' }, select: DEVICE_SELECT,
    });
    const [baselines, states, newest] = await Promise.all([
      prisma.configBaseline.findMany({ where: CURRENT }),
      prisma.configDriftState.findMany(),
      this.newestBackups(devices.map((d) => d.id)),
    ]);
    const baselineOf = new Map(baselines.map((b) => [b.deviceId, b]));
    const stateOf = new Map(states.map((s) => [s.deviceId, s]));
    const rows = devices
      .map((d) => this.describe(d, { baseline: baselineOf.get(d.id) || null, stored: stateOf.get(d.id), newest: newest.get(d.id) }))
      .filter((row) => row.obstacle !== 'unsupported');
    const counts = Object.fromEntries(STATES.map((state) => [state, rows.filter((r) => r.state === state).length]));
    return {
      devices: rows,
      counts,
      leftOut: devices.length - rows.length,
      recentDays: RECENT_DAYS,
    };
  }

  /** One device, with who approved what. `applicable` false: it has no config of its own to compare. */
  async get(deviceId) {
    const prisma = getPrisma();
    const device = await prisma.device.findUnique({ where: { id: deviceId }, select: DEVICE_SELECT });
    if (!device) throw httpError(404, 'Device not found');
    if (device.type === WATCHED_TYPE) return { applicable: false };
    const [history, stored, newest] = await Promise.all([
      prisma.configBaseline.findMany({ where: { deviceId }, orderBy: { acceptedAt: 'desc' }, take: HISTORY_LIMIT }),
      prisma.configDriftState.findUnique({ where: { deviceId } }),
      this.newestBackups([deviceId]),
    ]);
    const baseline = history.find((b) => !b.replacedAt) || null;
    const row = this.describe(device, { baseline, stored, newest: newest.get(deviceId) });
    if (row.obstacle === 'unsupported') return { applicable: false };
    return {
      applicable: true,
      recentDays: RECENT_DAYS,
      ...row,
      history: history.map((b) => ({
        id: b.id, backupId: b.backupId, backupAt: b.backupAt, kind: b.kind, note: b.note, acceptedAt: b.acceptedAt, acceptedByName: b.acceptedByName, replacedAt: b.replacedAt,
      })),
    };
  }

  /**
   * What the last comparison found: the baseline against the backup it was
   * compared with, both without the lines that don't count. Shaped like
   * configBackupService.diffBackups(). `patch` is null (`tooLarge`) when the
   * two are too different to work out in time.
   */
  async diff(deviceId) {
    const prisma = getPrisma();
    const baseline = await prisma.configBaseline.findFirst({
      where: { deviceId, ...CURRENT }, include: { backup: { select: BACKUP_SELECT }, device: { select: { name: true } } },
    });
    if (!baseline?.backup) throw httpError(404, 'This device has no baseline');
    const stored = await prisma.configDriftState.findUnique({ where: { deviceId } });
    if (stored?.baselineId !== baseline.id) throw httpError(409, 'This device has not been compared with its baseline yet');
    const compared = await prisma.configBackup.findUnique({ where: { id: stored.backupId }, select: BACKUP_SELECT });
    if (!compared || !artifactOf(compared, baseline.kind)) throw httpError(409, 'The backup it was compared with is no longer kept');

    let texts;
    try {
      texts = await Promise.all([baseline.backup, compared].map((b) => readNormalized(b, baseline.kind)));
    } catch (error) {
      logger.warn(`Config drift: backup file of device ${deviceId} could not be read: ${error.message}`);
      throw httpError(409, 'A file of these backups is missing from the backup storage');
    }
    const [from, to] = texts;
    const { name } = baseline.device;
    const result = unifiedDiff(
      `${name} approved @ ${baseline.backupAt.toISOString()}`,
      `${name} @ ${compared.createdAt.toISOString()}`,
      from, to, { timeoutMs: DIFF_TIMEOUT_MS },
    );
    return {
      from: { id: baseline.backup.id, createdAt: baseline.backupAt, deviceName: name },
      to: { id: compared.id, createdAt: compared.createdAt, deviceName: name },
      kind: baseline.kind,
      kinds: [baseline.kind],
      identical: from === to,
      additions: result?.additions ?? null,
      deletions: result?.deletions ?? null,
      patch: result?.patch ?? null,
      tooLarge: !result,
    };
  }
}

module.exports = new ConfigDriftService();
module.exports.DRIFT_RULE = DRIFT_RULE;
