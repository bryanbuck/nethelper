import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import askService from '@/services/ask.service'
import { AI_ASK } from '@/models/ai'

const POLL_MS = 5000

/**
 * The Ask panel's conversation, for this tab only (kept in memory, cleared
 * on sign-out or when another user signs in). Answers arrive over the
 * socket; a poll every few seconds covers a socket that is down.
 */
export const useAskStore = defineStore('ask', () => {
  const availability = ref(null) // { available, reason, questionsLeft, ... } or null before the first check
  const userId = ref(null)
  const open = ref(false)
  const entries = ref([]) // { id, question, status, tools, answer, error, ai, deviceName }
  let poller = null

  const available = computed(() => !!availability.value?.available)
  const running = computed(() => entries.value.find((e) => e.status === 'running') || null)

  function reset() {
    stopPolling()
    entries.value = []
    open.value = false
  }

  /** Check whether this user may ask; a new user starts with an empty panel. */
  async function load(forUserId) {
    if (forUserId !== userId.value) {
      reset()
      userId.value = forUserId
    }
    if (!forUserId) {
      availability.value = null
      return
    }
    try {
      availability.value = await askService.availability()
    } catch {
      availability.value = { available: false, reason: 'error' }
    }
  }

  function patch(id, data) {
    const entry = entries.value.find((e) => e.id === id)
    if (!entry) return null
    Object.assign(entry, data)
    if (entry.status !== 'running' && !running.value) stopPolling()
    return entry
  }

  function stopPolling() {
    if (poller) clearInterval(poller)
    poller = null
  }

  function startPolling() {
    stopPolling()
    poller = setInterval(async () => {
      const current = running.value
      if (!current) return stopPolling()
      try {
        const ask = await askService.get(current.id)
        if (ask.status !== 'running') patch(ask.id, ask)
      } catch {
        // the next tick tries again; a lost question ends with the server's KEEP time
      }
    }, POLL_MS)
  }

  /** The finished questions and answers, as context for the next question. */
  function history() {
    return entries.value
      .filter((e) => e.status === 'done' && e.answer?.text)
      .slice(-AI_ASK.MAX_HISTORY)
      .map((e) => ({ id: e.id, question: e.question, answer: e.answer.text.slice(0, AI_ASK.MAX_HISTORY_ANSWER_CHARS) }))
  }

  async function ask(question, device = null) {
    const { questionsLeft, ...ask } = await askService.start({ question, history: history(), deviceId: device?.id })
    if (availability.value && questionsLeft !== undefined) availability.value = { ...availability.value, questionsLeft }
    entries.value.push({ ...ask, deviceName: device?.name || null })
    startPolling()
    return ask
  }

  async function stop() {
    const current = running.value
    if (!current) return
    await askService.cancel(current.id)
  }

  function clear() {
    entries.value = entries.value.filter((e) => e.status === 'running')
  }

  // Socket events, sent to this user only
  function handleProgress({ id, tool, turn, code }) {
    const entry = entries.value.find((e) => e.id === id)
    if (entry?.status === 'running') entry.tools.push({ turn, tool, ...(code ? { code } : {}) })
  }

  function handleDone(ask) {
    patch(ask.id, ask)
  }

  return { availability, available, open, entries, running, load, ask, stop, clear, reset, history, handleProgress, handleDone }
})
