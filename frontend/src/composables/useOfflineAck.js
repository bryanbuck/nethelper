import { ref } from 'vue'
import deviceService from '@/services/device.service'
import { useDevicesStore } from '@/stores/devices'
import { useNotificationsStore } from '@/stores/notifications'
import { DeviceStatus, effectiveStatus } from '@/models/Device'

const count = (n) => `${n} device${n === 1 ? '' : 's'}`

/**
 * What an acknowledgement did, for the status bar. Only offline devices can
 * be acknowledged: the rest of a selection is left alone, and said so.
 */
export function offlineAckMessage(acknowledged, selected, { updated, notOffline = 0 }) {
  if (!acknowledged) return updated ? `Acknowledgement removed from ${count(updated)}` : 'None of these devices was acknowledged'
  const already = selected - updated - notOffline
  const rest = [
    already > 0 && `${already} already acknowledged`,
    notOffline > 0 && `${notOffline} not offline`
  ].filter(Boolean).join(', ')
  if (!updated) return `Nothing to acknowledge: ${rest}`
  return `Acknowledged ${count(updated)}${rest ? ` (${rest})` : ''}`
}

/** Acknowledge offline devices, or take it back (Devices lists, device page). */
export function useOfflineAck() {
  const devicesStore = useDevicesStore()
  const notifications = useNotificationsStore()
  const ackBusy = ref(false)

  /** @returns {Promise<boolean>} false when it failed (already reported) */
  async function setAcknowledged(ids, acknowledged) {
    ackBusy.value = true
    try {
      const result = await deviceService.setAcknowledged(ids, acknowledged)
      // The server also sends the mark to every open page; this one needn't wait.
      for (const device of devicesStore.devices.filter((d) => ids.includes(d.id))) {
        if (!acknowledged) devicesStore.updateDeviceLocally(device.id, { offlineAckedAt: null })
        else if (effectiveStatus(device) === DeviceStatus.OFFLINE && !device.offlineAckedAt) {
          devicesStore.updateDeviceLocally(device.id, { offlineAckedAt: new Date().toISOString() })
        }
      }
      notifications.showSuccess(offlineAckMessage(acknowledged, ids.length, result))
      return true
    } catch (err) {
      notifications.showError(err.userMessage || err.message, acknowledged ? 'Not acknowledged' : 'Acknowledgement not removed')
      return false
    } finally {
      ackBusy.value = false
    }
  }

  return { ackBusy, setAcknowledged }
}
