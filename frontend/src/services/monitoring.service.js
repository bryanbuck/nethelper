import api from './api'
import { handleApiError } from '@/utils/apiError'

/**
 * Settings → Monitoring (/settings/monitoring): metrics export on/off and the
 * device page's "Open in" links. Every role reads it; admins save it.
 */
class MonitoringService {
  /** @returns {Promise<{ metricsEnabled, metricsAvailable, metricsActive, deviceLinks, updatedAt }>} */
  async get () {
    try {
      const response = await api.get('/settings/monitoring')
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'loading the monitoring settings')
    }
  }

  /** Admin. Either field may be left out. */
  async save ({ metricsEnabled, deviceLinks }) {
    try {
      const response = await api.put('/settings/monitoring', { metricsEnabled, deviceLinks })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'saving the monitoring settings')
    }
  }
}

export default new MonitoringService()
