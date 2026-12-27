/**
 * How config drift reads (backend services/config-drift.service.js): a
 * device's newest backup against the one approved as its baseline.
 */

export const DRIFT_STATES = [
  { value: 'drifted', title: 'Drifted', icon: 'mdi-file-alert-outline', color: 'warning' },
  { value: 'unknown', title: 'Unknown', icon: 'mdi-help-circle-outline', color: 'default' },
  { value: 'matches', title: 'Matches', icon: 'mdi-check-circle-outline', color: 'success' },
  { value: 'no-baseline', title: 'No baseline', icon: 'mdi-minus-circle-outline', color: 'default' }
]

export const driftState = (value) => DRIFT_STATES.find((s) => s.value === value) || DRIFT_STATES[1] // unknown

export const KIND_LABELS = { cli: 'CLI', structured: 'JSON' }

const day = (value) => new Date(value).toLocaleDateString()

/** "12 lines added, 3 removed" */
export function linesText(last) {
  if (last?.linesAdded == null) return 'Too many lines to count'
  return `${last.linesAdded} line${last.linesAdded === 1 ? '' : 's'} added, ${last.linesRemoved} removed`
}

/** One line under the state: how much it drifted, or why nothing is known. Empty when the state says it all. */
export function driftText(row) {
  const { state, reason, last } = row
  if (state === 'drifted') return `${linesText(last)}, since ${day(last.driftSince)}`
  if (state === 'matches') return `Backup of ${day(last.backupAt)} matches`
  if (reason === 'no-backup') return row.obstacle || 'Never backed up'
  if (state === 'no-baseline') return ''
  if (reason === 'old') return `Last compared with a backup of ${day(last.backupAt)}: it ${last.state === 'drifted' ? 'differed' : 'matched'}`
  return 'Not compared yet'
}

/** Why the newest backup is not the one that was compared, or null. */
export function skippedText(row) {
  if (row.last?.skipped === 'kind-missing') {
    return `A newer backup has no ${KIND_LABELS[row.baseline.kind]} copy, which is what the baseline holds, so it was not compared.`
  }
  if (row.last?.skipped === 'unreadable') return 'A newer backup could not be read from the backup storage, so it was not compared.'
  return null
}

/** The backup "Set baseline" offers: the newest, unless it is the baseline already. */
export function acceptable(row) {
  return row.newestBackup && row.newestBackup.id !== row.baseline?.backupId ? row.newestBackup : null
}

const rank = (row) => DRIFT_STATES.indexOf(driftState(row.state))

/** The rows a filter keeps, drifted devices first (within a state, as listed: by name). */
export function filterDrift(rows, { state = null, search = '' } = {}) {
  const text = (search || '').trim().toLowerCase()
  return rows.filter((row) => (!state || row.state === state)
    && (!text || [row.device.name, row.device.model, row.device.location, row.baseline?.note, row.baseline?.acceptedByName]
      .some((value) => value?.toLowerCase().includes(text))))
    .sort((a, b) => rank(a) - rank(b))
}
