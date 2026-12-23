import api from './api'
import { handleApiError } from '@/utils/apiError'

/** Reports (backend routes/report.routes.js) and their time zone setting. */
class ReportsService {
  /** @returns {Promise<{ reports: { id, title, description }[], savedMonths: string[], timeZone, serverTimeZone, activeTimeZone }>} */
  async list () {
    try {
      const response = await api.get('/reports')
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'loading the reports')
    }
  }

  /** One report. params: { period, site, group, vendor, class }; empty ones are left out. */
  async run (id, params = {}) {
    try {
      const query = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== null && v !== undefined && v !== ''))
      const response = await api.get(`/reports/${encodeURIComponent(id)}`, { params: query })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'loading the report')
    }
  }

  /**
   * Seconds in each status per day over every device, for a trend (same params as run()).
   * @returns {Promise<{ from, to, timeZone, recording: boolean, days: { day, estimated, devices, online, warning, offline, maintenance }[] }>}
   */
  async statusDays (params = {}) {
    try {
      const response = await api.get('/reports/status-days', { params })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'loading the status history')
    }
  }

  async getConfig () {
    try {
      const response = await api.get('/settings/reports')
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'loading the report settings')
    }
  }

  /** Admin. timeZone: a zone name, or null for the server's own. */
  async saveConfig (timeZone) {
    try {
      const response = await api.put('/settings/reports', { timeZone })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'saving the report settings')
    }
  }
}

export default new ReportsService()
