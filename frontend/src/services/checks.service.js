import api from './api'
import { handleApiError } from '@/utils/apiError'

/** Service checks (backend routes/check.routes.js). */
class ChecksService {
  /**
   * @param {Object} params - { deviceId?: string|'none', status?: string[], type?: string[], q?: string }
   * @returns {Promise<{ data: Object[], summary: Object }>}
   */
  async list(params = {}) {
    try {
      const query = { ...params }
      for (const key of ['status', 'type']) if (Array.isArray(query[key])) query[key] = query[key].join(',') || undefined
      Object.keys(query).forEach((k) => (query[k] == null || query[k] === '') && delete query[k])
      const response = await api.get('/checks', { params: query })
      return response.data
    } catch (error) {
      throw handleApiError(error, 'loading checks')
    }
  }

  /** One check with its recent status changes (`events`). */
  async get(id) {
    try {
      const response = await api.get(`/checks/${id}`)
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'loading the check')
    }
  }

  /** Hourly results and latency: { range, from, to, totals, points }. */
  async history(id, range = '24h') {
    try {
      const response = await api.get(`/checks/${id}/history`, { params: { range } })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'loading the check history')
    }
  }

  async create(check) {
    try {
      const response = await api.post('/checks', check)
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'adding the check')
    }
  }

  async update(id, patch) {
    try {
      const response = await api.put(`/checks/${id}`, patch)
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'saving the check')
    }
  }

  async remove(id) {
    try {
      await api.delete(`/checks/${id}`)
    } catch (error) {
      throw handleApiError(error, 'deleting the check')
    }
  }

  /** One action on several checks: { action, done, skipped: [{ id, reason }] }. */
  async bulk(ids, action) {
    try {
      const response = await api.post('/checks/bulk', { ids, action })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'changing the checks')
    }
  }

  /** Run an unsaved check once: { outcome, latencyMs, message, data, target }. */
  async test(check) {
    try {
      const response = await api.post('/checks/test', check)
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'testing the check')
    }
  }

  /** Run a saved check now; returns it updated. */
  async run(id) {
    try {
      const response = await api.post(`/checks/${id}/run`)
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'running the check')
    }
  }
}

export default new ChecksService()
