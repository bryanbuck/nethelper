import api from './api'
import { handleApiError } from '@/utils/apiError'

class DeviceService {
  /**
   * Recent live-state events for a device, newest first.
   * @param {Object} params - { limit, before, type }
   */
  async getDeviceEvents(id, params = {}) {
    try {
      const response = await api.get(`/devices/${id}/events`, { params })
      return response.data
    } catch (error) {
      throw handleApiError(error, 'fetching device events')
    }
  }

  /**
   * The History tab's data: { from, to, lanes, markers }.
   * @param {Object} params - { range: '24h'|'7d'|'30d' } or { from, to }
   */
  async getDeviceHistory(id, params = {}) {
    try {
      const response = await api.get(`/devices/${id}/history`, { params })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'fetching device history')
    }
  }

  /** Ping availability per calendar month in `tz` (GET /devices/:id/availability). */
  async getDeviceAvailability(id, params = {}) {
    try {
      const response = await api.get(`/devices/${id}/availability`, { params })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'fetching device availability')
    }
  }

  /**
   * What else holds this device's IP address:
   * { ip, mac, macFrom ('neighbor' or a cloud integration's name), sameMac, sources: [{ key, label, status, items }] }.
   */
  async lookupAddress(id) {
    try {
      const response = await api.get(`/devices/${id}/address-lookup`)
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'looking up the address')
    }
  }

  /** Turn always-on live state monitoring on or off. */
  async setLiveMonitoring(id, enabled) {
    try {
      const response = await api.patch(`/devices/${id}/live-monitoring`, { enabled })
      return response.data
    } catch (error) {
      throw handleApiError(error, 'changing live monitoring')
    }
  }

  /** Every location set on a device of this class ('network' | 'watched'), sorted. */
  async getLocations(deviceClass) {
    try {
      const response = await api.get('/devices/locations', { params: deviceClass ? { class: deviceClass } : {} })
      return response.data.data || []
    } catch (error) {
      throw handleApiError(error, 'loading device locations')
    }
  }

  /** Groups of devices that look like the same hardware: [{ key, reason, devices }]. */
  async getDuplicates() {
    try {
      const response = await api.get('/devices/duplicates')
      return response.data
    } catch (error) {
      throw handleApiError(error, 'checking for duplicate devices')
    }
  }

  /**
   * The real serial/MAC for these devices, as the cloud or the device reports
   * it: { identity: { serial, macAddress, source, label } | null, serialConflict, needsChoice }.
   * Changes nothing, but contacts the cloud and possibly the device.
   */
  async previewMerge(targetId, sourceIds) {
    try {
      const response = await api.post('/devices/merge/preview', { targetId, sourceIds })
      return response.data
    } catch (error) {
      throw handleApiError(error, 'checking the device identity')
    }
  }

  /** Fold sourceIds into targetId; the sources are deleted. Returns the merged device. */
  async mergeDevices(targetId, sourceIds, identityFrom = null) {
    try {
      const response = await api.post('/devices/merge', { targetId, sourceIds, identityFrom })
      return response.data
    } catch (error) {
      throw handleApiError(error, 'merging devices')
    }
  }

  /**
   * What linking apiCredentialId to these devices would do (null = unlink):
   * { credential, devices: [{ id, name, outcome, reason, warning, current, ... }], counts }.
   * Changes nothing.
   */
  async previewCredentialAssignment(deviceIds, apiCredentialId) {
    try {
      const response = await api.post('/devices/credential/preview', { deviceIds, apiCredentialId })
      return response.data
    } catch (error) {
      throw handleApiError(error, 'checking the credential assignment')
    }
  }

  /** Link apiCredentialId to the devices (null unlinks). Same shape as the preview, plus `updated`. */
  async assignCredential(deviceIds, apiCredentialId) {
    try {
      const response = await api.post('/devices/credential', { deviceIds, apiCredentialId })
      return response.data
    } catch (error) {
      throw handleApiError(error, 'assigning the credential')
    }
  }

  /**
   * Acknowledge devices that are offline, or take it back:
   * { updated, notOffline }, notOffline being the ones left alone.
   */
  async setAcknowledged(ids, acknowledged) {
    try {
      const response = await api.post('/devices/acknowledge', { ids, acknowledged })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, acknowledged ? 'acknowledging devices' : 'removing the acknowledgement')
    }
  }

  /**
   * "Alert when offline" and/or its delay for watched devices: { updated }.
   * Leave either undefined to keep each device's own; a delay of null = the rule's.
   */
  // Ping monitoring on or off for many network devices; watched devices are always pinged.
  async setPingEnabled(ids, enabled) {
    try {
      const response = await api.post('/devices/ping', { ids, enabled })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'changing ping monitoring')
    }
  }

  async setOfflineAlerts(ids, enabled, alertDelaySeconds) {
    try {
      const response = await api.post('/devices/watch-alerts', {
        ids,
        ...(enabled !== undefined && { enabled }),
        ...(alertDelaySeconds !== undefined && { alertDelaySeconds })
      })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'changing offline alerts')
    }
  }

  async setWatchedCategory(ids, category) {
    try {
      const response = await api.post('/devices/watch-category', { ids, category })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'changing the category')
    }
  }

  async getDevices(params = {}) {
    try {
      const response = await api.get('/devices', { params })
      return response.data
    } catch (error) {
      console.error('Error fetching devices:', error)
      throw handleApiError(error, 'fetching devices')
    }
  }

  // Device groups (automation triggers and targets use them)
  async getDeviceGroups() {
    try {
      const response = await api.get('/devices/groups')
      return response.data.data || []
    } catch (error) {
      throw handleApiError(error, 'fetching device groups')
    }
  }

  async createDeviceGroup({ name, description }) {
    try {
      const response = await api.post('/devices/groups', { name, description })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'creating the device group')
    }
  }

  /** Rename or re-describe a group; membership changes go through updateGroupMembers. */
  async updateDeviceGroup(groupId, { name, description }) {
    try {
      const response = await api.put(`/devices/groups/${groupId}`, { name, description })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'updating the device group')
    }
  }

  async deleteDeviceGroup(groupId) {
    try {
      await api.delete(`/devices/groups/${groupId}`)
    } catch (error) {
      throw handleApiError(error, 'deleting the device group')
    }
  }

  /** Add and/or remove devices, leaving the group's other members alone. */
  async updateGroupMembers(groupId, { add = [], remove = [] }) {
    try {
      const response = await api.post(`/devices/groups/${groupId}/members`, { add, remove })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'changing the group\'s devices')
    }
  }

  /** Fleet-wide status counts ({ total, online, offline, warning }) without the rows. */
  /** Counts by status of one device class: 'network' (the fleet) or 'watched'. */
  async getStatusSummary(deviceClass = 'network') {
    try {
      const response = await api.get('/devices', { params: { limit: 1, class: deviceClass } })
      return response.data.summary || null
    } catch (error) {
      console.error('Error fetching the device status summary:', error)
      throw handleApiError(error, 'fetching device status counts')
    }
  }

  async getDevicesWithPagination(options = {}) {
    const {
      page = 1,
      itemsPerPage = 10,
      sortBy = [],
      search = '',
      filters = {}
    } = options

    try {
      // itemsPerPage -1 is the table's "All": no limit means every row
      // A list filter's values go comma-separated (?status=offline,warning);
      // unset filters stay off the URL
      const filterParams = Object.fromEntries(Object.entries(filters)
        .filter(([, value]) => (Array.isArray(value) ? value.length : value))
        .map(([key, value]) => [key, Array.isArray(value) ? value.join(',') : value]))
      const params = {
        ...(itemsPerPage > 0 && { page, limit: itemsPerPage }),
        search,
        ...filterParams
      }

      if (sortBy.length > 0) {
        params.sortBy = sortBy[0].key
        params.sortOrder = sortBy[0].order
      }

      const response = await api.get('/devices', { params })

      // Backend returns { success, data, count } (count = matching rows), plus
      // a fleet-wide status summary when paged
      const devices = response.data.data || []
      const total = response.data.count ?? devices.length

      return {
        data: devices,
        summary: response.data.summary || null,
        pagination: {
          page,
          itemsPerPage,
          total,
          totalPages: itemsPerPage > 0 ? Math.ceil(total / itemsPerPage) : 1
        }
      }
    } catch (error) {
      console.error('Error fetching devices with pagination:', error)
      throw handleApiError(error, 'fetching devices')
    }
  }

  async getDevice(id) {
    try {
      const response = await api.get(`/devices/${id}`)
      return response.data
    } catch (error) {
      console.error('Error fetching device:', error)
      throw handleApiError(error, 'fetching device details')
    }
  }

  async createDevice(deviceData) {
    try {
      const response = await api.post('/devices', deviceData)
      return response.data
    } catch (error) {
      console.error('Error creating device:', error)
      throw handleApiError(error, 'creating device')
    }
  }

  async updateDevice(id, deviceData) {
    try {
      const response = await api.put(`/devices/${id}`, deviceData)
      return response.data
    } catch (error) {
      console.error('Error updating device:', error)
      throw handleApiError(error, 'updating device')
    }
  }

  async deleteDevice(id) {
    try {
      const response = await api.delete(`/devices/${id}`)
      return response.data
    } catch (error) {
      console.error('Error deleting device:', error)
      throw handleApiError(error, 'deleting device')
    }
  }

  /**
   * Sync device inventory from the cloud.
   * @param {string|null} integrationId - sync one integration, or all active ones when null
   */
  async syncDevices(integrationId = null) {
    try {
      const response = await api.post('/devices/sync', integrationId ? { integrationId } : {})
      return response.data
    } catch (error) {
      console.error('Error syncing devices:', error)
      throw handleApiError(error, 'syncing devices')
    }
  }

  // Device Polling API Methods
  async getAvailablePollers() {
    try {
      const response = await api.get('/devices/poll/pollers')
      return response.data
    } catch (error) {
      console.error('Error fetching available pollers:', error)
      throw error
    }
  }

  async pollDevices(poller, deviceIds) {
    try {
      const response = await api.post('/devices/poll', {
        poller,
        deviceIds
      })
      return response.data
    } catch (error) {
      console.error('Error polling devices:', error)
      throw error
    }
  }

  async pollDeviceFirmware(deviceIds) {
    return this.pollDevices('firmware', deviceIds)
  }

  async pollDeviceSystem(deviceIds) {
    return this.pollDevices('system', deviceIds)
  }

  async pollDeviceBackup(deviceIds) {
    return this.pollDevices('backup', deviceIds)
  }

  async pollDeviceLoginSessions(deviceIds) {
    return this.pollDevices('login-sessions', deviceIds)
  }

}

export default new DeviceService()