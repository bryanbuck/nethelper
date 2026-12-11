import api from './api'
import { handleApiError } from '@/utils/apiError'

/**
 * The Ask panel (/api/v1/ai/ask): a question about the network, answered by
 * the AI provider in Settings → AI. The answer arrives over the socket
 * (ai:ask:progress, ai:ask:done) or from get().
 */
class AskService {
  /** { available, reason?, minRole?, limits? } for the signed-in user */
  async availability() {
    try {
      const response = await api.get('/ai/ask')
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'checking the Ask panel')
    }
  }

  /** Start answering; returns the ask ({ id, status: 'running', ... }) */
  async start({ question, history, deviceId }) {
    try {
      const response = await api.post('/ai/ask', { question, history, deviceId: deviceId || null })
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'asking')
    }
  }

  async get(id) {
    try {
      const response = await api.get(`/ai/ask/${id}`)
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'loading the answer')
    }
  }

  async cancel(id) {
    try {
      const response = await api.delete(`/ai/ask/${id}`)
      return response.data.data
    } catch (error) {
      throw handleApiError(error, 'stopping the question')
    }
  }
}

export default new AskService()
