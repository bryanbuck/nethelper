/**
 * One cloud integration's health for System Status (pure; no requires so the
 * frontend's parity spec can load it). States, worst first:
 *   failing      - the last call failed with no success since, or its sync
 *                  alert is open
 *   rate-limited - the last call was refused for the cloud's request quota,
 *                  with no success since
 *   degraded     - calls failed in the last hour, or under 10% of the quota is left
 *   idle         - no call since the server started
 *   ok
 *   inactive     - the integration is turned off
 * Display labels/colors: frontend/src/models/system.js CLOUD_HEALTH (parity-tested).
 */

const HEALTH_STATES = ['failing', 'rate-limited', 'degraded', 'idle', 'ok', 'inactive'];
const QUOTA_LOW_SHARE = 0.1;

const time = (iso) => (iso ? Date.parse(iso) : null);

/**
 * @param {{ isActive: boolean, api: object|null (api-stats summary),
 *   syncAlert: { title }|null, now?: number }} input
 * @returns {{ state: string, reason: string }}
 */
function integrationHealth({ isActive, api, syncAlert = null, now = Date.now() }) {
  if (!isActive) return { state: 'inactive', reason: 'Turned off in Settings' };
  const lastError = time(api?.lastError?.at);
  const lastSuccess = time(api?.lastSuccessAt);
  if (lastError && (!lastSuccess || lastError > lastSuccess)) {
    if (api.lastError.status === 429) {
      return { state: 'rate-limited', reason: 'The cloud refused the last call: too many requests' };
    }
    return { state: 'failing', reason: api.lastError.message || 'The last call failed' };
  }
  if (syncAlert) return { state: 'failing', reason: syncAlert.title || 'Device sync failed' };
  const hour = api?.hour;
  if (hour && (hour.rateLimited || hour.errors)) {
    const parts = [];
    if (hour.rateLimited) parts.push(`${hour.rateLimited} rate-limited`);
    if (hour.errors) parts.push(`${hour.errors} failed`);
    return { state: 'degraded', reason: `${parts.join(' and ')} in the last hour` };
  }
  const quota = api?.quota;
  if (quota && quota.limit > 0 && quota.remaining !== null && quota.remaining < quota.limit * QUOTA_LOW_SHARE
    && (!quota.resetAt || time(quota.resetAt) > now)) {
    return { state: 'degraded', reason: `Only ${quota.remaining} of ${quota.limit} requests left in the cloud's quota` };
  }
  if (!api?.lastCallAt) return { state: 'idle', reason: 'No call since the server started' };
  return { state: 'ok', reason: 'Calls are succeeding' };
}

module.exports = { HEALTH_STATES, QUOTA_LOW_SHARE, integrationHealth };
