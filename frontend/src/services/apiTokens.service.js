import api from './api'
import { handleApiError } from '@/utils/apiError'

/**
 * Personal API tokens for the MCP server (/api-tokens). The token itself comes
 * back once, from create(); lists carry only its display prefix.
 */
class ApiTokenService {
  async list () {
    try {
      const response = await api.get('/api-tokens')
      return response.data.data || []
    } catch (error) {
      throw handleApiError(error, 'loading your API tokens')
    }
  }

  /** Admin: every user's tokens, each with `user` { id, name, email, role }. */
  async listAll () {
    try {
      const response = await api.get('/api-tokens/all')
      return response.data.data || []
    } catch (error) {
      throw handleApiError(error, 'loading API tokens')
    }
  }

  /** @returns {Promise<Object>} the new token's row plus `token`, shown once */
  async create ({ name, role, dataClasses, deviceScope, expiresInDays }) {
    try {
      const response = await api.post('/api-tokens', { name, role, dataClasses, deviceScope, expiresInDays })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'creating the API token')
    }
  }

  /** Admin: replace a token's data classes (the way to grant config). */
  async setDataClasses (id, dataClasses) {
    try {
      const response = await api.patch(`/api-tokens/${id}/data-classes`, { dataClasses })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'changing the token\'s data')
    }
  }

  async revoke (id) {
    try {
      await api.delete(`/api-tokens/${id}`)
    } catch (error) {
      throw handleApiError(error, 'revoking the API token')
    }
  }
}

export default new ApiTokenService()
