/**
 * How Settings -> Credentials shows a cloud integration's state: its last
 * device sync first (the scheduled sync proves the credentials, the API and
 * the inventory every hour), the on-demand connection test second.
 */
import { timeAgo } from '@/models/activity'

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * The integration's last sync (`integration.lastSync` from the list:
 * { at, status success|failed, error, devices, succeededAt } | null):
 * { icon, color, text, detail, title }.
 */
export function lastSyncInfo(lastSync, { isActive = true, now = Date.now() } = {}) {
  if (!lastSync?.at) {
    return {
      icon: 'mdi-sync-off',
      color: 'grey',
      text: isActive ? 'Not synced yet' : 'Not synced (inactive)',
      detail: null,
      title: null,
    }
  }
  const title = new Date(lastSync.at).toLocaleString()
  if (lastSync.status === 'failed') {
    const since = lastSync.succeededAt
      ? `Last successful sync ${timeAgo(lastSync.succeededAt, now)}`
      : 'No successful sync yet'
    return {
      icon: 'mdi-sync-alert',
      color: 'error',
      text: `Last sync failed ${timeAgo(lastSync.at, now)}`,
      detail: [lastSync.error, since].filter(Boolean).join(' · '),
      title,
    }
  }
  return {
    icon: 'mdi-sync',
    color: 'success',
    text: `Last sync ${timeAgo(lastSync.at, now)}` +
      (lastSync.devices != null ? ` · ${plural(lastSync.devices, 'device')} listed` : ''),
    detail: null,
    title,
  }
}

/** The last connection test (lastTested/lastTestStatus): { icon, color, text, title }. */
export function lastTestInfo(integration, now = Date.now()) {
  if (!integration?.lastTested) {
    return { icon: 'mdi-help-circle', color: 'grey', text: 'Never tested', title: null }
  }
  const failed = integration.lastTestStatus === 'failed'
  return {
    icon: failed ? 'mdi-alert-circle' : 'mdi-check-circle',
    color: failed ? 'error' : integration.lastTestStatus === 'success' ? 'success' : 'grey',
    text: `${failed ? 'Test failed' : 'Test passed'} ${timeAgo(integration.lastTested, now)}`,
    title: new Date(integration.lastTested).toLocaleString()
  }
}
