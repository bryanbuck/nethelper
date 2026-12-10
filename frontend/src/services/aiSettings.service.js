import api from './api'
import { handleApiError } from '@/utils/apiError'

/** Settings → AI (admin only): the LLM provider automation AI steps call. */
class AiSettingsService {
  /** { config (key masked as ***) | null, defaults, limits, models } */
  async get() {
    try {
      const response = await api.get('/settings/ai')
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'loading the AI settings')
    }
  }

  async save(settings) {
    try {
      const response = await api.put('/settings/ai', settings)
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'saving the AI settings')
    }
  }

  async remove() {
    try {
      const response = await api.delete('/settings/ai')
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'removing the AI settings')
    }
  }

  /** One small call with the card's settings: { ok, model, ms } or { ok: false, error, code } */
  async test(settings) {
    try {
      const response = await api.post('/settings/ai/test', { settings })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'testing the AI provider')
    }
  }

  /** Tokens today and this month, budgets, the hourly cap, the last error */
  async usage() {
    try {
      const response = await api.get('/settings/ai/usage')
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'loading the AI usage')
    }
  }
}

export default new AiSettingsService()
