import { setActivePinia, createPinia } from 'pinia'
import { vi } from 'vitest'

vi.mock('@/services/ask.service', () => ({
  default: { availability: vi.fn(), start: vi.fn(), get: vi.fn(), cancel: vi.fn() }
}))

const { default: askService } = await import('@/services/ask.service')
const { useAskStore } = await import('@/stores/ask')

describe('ask store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    Object.values(askService).forEach((fn) => fn.mockReset())
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  test('a new user starts with an empty panel; availability comes from the server', async () => {
    askService.availability.mockResolvedValue({ available: true })
    const store = useAskStore()
    await store.load('u1')
    expect(store.available).toBe(true)
    store.entries.push({ id: 'a', status: 'done', question: 'q', answer: { text: 'x' }, tools: [] })
    await store.load('u1')
    expect(store.entries).toHaveLength(1)
    askService.availability.mockResolvedValue({ available: false, reason: 'role' })
    await store.load('u2')
    expect(store.entries).toHaveLength(0)
    expect(store.available).toBe(false)
    await store.load(null)
    expect(store.availability).toBe(null)
  })

  test('asks with the earlier answers and the device, then follows the socket', async () => {
    askService.availability.mockResolvedValue({ available: true })
    askService.start.mockResolvedValue({ id: 'a2', status: 'running', question: 'and now?', tools: [], questionsLeft: 4 })
    const store = useAskStore()
    await store.load('u1')
    store.entries.push({ id: 'a1', status: 'done', question: 'what is down?', answer: { text: 'nothing' }, tools: [] })
    store.entries.push({ id: 'a0', status: 'failed', question: 'broken', error: 'x', tools: [] })
    await store.ask('and now?', { id: 'd1', name: 'core-sw' })
    expect(askService.start).toHaveBeenCalledWith({ question: 'and now?', history: [{ id: 'a1', question: 'what is down?', answer: 'nothing' }], deviceId: 'd1' })
    expect(store.running.id).toBe('a2')
    expect(store.availability).toEqual({ available: true, questionsLeft: 4 })
    expect(store.running.deviceName).toBe('core-sw')

    store.handleProgress({ id: 'a2', tool: 'get_device', turn: 1 })
    expect(store.running.tools).toEqual([{ turn: 1, tool: 'get_device' }])
    store.handleDone({ id: 'a2', status: 'done', answer: { text: 'fine', confidence: 'high' }, tools: [{ turn: 1, tool: 'get_device' }] })
    expect(store.running).toBe(null)
    expect(store.entries.at(-1).answer.text).toBe('fine')
  })

  test('a poll finishes the question when the socket missed it', async () => {
    askService.start.mockResolvedValue({ id: 'a1', status: 'running', question: 'q', tools: [] })
    askService.get.mockResolvedValue({ id: 'a1', status: 'failed', error: 'AI is turned off', tools: [] })
    const store = useAskStore()
    await store.ask('q')
    await vi.advanceTimersByTimeAsync(5000)
    expect(askService.get).toHaveBeenCalledWith('a1')
    expect(store.entries[0]).toMatchObject({ status: 'failed', error: 'AI is turned off' })
    await vi.advanceTimersByTimeAsync(10000)
    expect(askService.get).toHaveBeenCalledTimes(1)
  })

  test('stop cancels the running question; clear keeps it', async () => {
    askService.start.mockResolvedValue({ id: 'a1', status: 'running', question: 'q', tools: [] })
    const store = useAskStore()
    store.entries.push({ id: 'a0', status: 'done', question: 'old', answer: { text: 'x' }, tools: [] })
    await store.ask('q')
    await store.stop()
    expect(askService.cancel).toHaveBeenCalledWith('a1')
    store.clear()
    expect(store.entries.map((e) => e.id)).toEqual(['a1'])
  })
})
