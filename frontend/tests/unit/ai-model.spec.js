// models/ai.js mirrors backend constants/ai.js (providers, models, limits,
// context sections, Step Output fields), plus its two text helpers.
import { createRequire } from 'node:module'
import * as model from '@/models/ai'

const backend = createRequire(import.meta.url)('../../../backend/src/constants/ai.js')

describe('models/ai mirrors backend constants/ai.js', () => {
  test('providers, models, efforts, limits', () => {
    expect(model.AI_PROVIDERS.map((p) => p.value)).toEqual(backend.AI_PROVIDERS)
    expect(model.ANTHROPIC_MODELS.map((m) => m.id)).toEqual(backend.ANTHROPIC_MODELS.map((m) => m.id))
    expect(model.AI_DATA_CLASSES.map((c) => c.value)).toEqual(backend.AI_DATA_CLASSES)
    expect(model.retentionNote(['claude-opus-5-6', null])).toContain('30-day')
    expect(model.retentionNote(['claude-opus-5-5', 'claude-sonnet-5-6'])).toBe('')
    expect(model.AI_EFFORTS.map((e) => e.value)).toEqual(backend.AI_EFFORTS)
    expect(model.AI_LIMITS).toEqual(backend.AI_LIMITS)
  })

  test('context sections and their data classes', () => {
    expect(Object.fromEntries(model.AI_CONTEXT_SECTIONS.map((s) => [s.value, s.dataClass])))
      .toEqual(Object.fromEntries(Object.entries(backend.AI_CONTEXT_SECTIONS).map(([k, v]) => [k, v.dataClass])))
    expect(model.AI_HISTORY_RANGES.map((r) => r.value)).toEqual(backend.AI_HISTORY_RANGES)
  })

  test('the answer: fields, confidence, limits, name rule', () => {
    expect(model.STEP_OUTPUT_FIELDS.map((f) => f.value)).toEqual(backend.AI_ANALYSIS.FIELDS)
    expect(model.AI_CONFIDENCE).toEqual(backend.AI_ANALYSIS.CONFIDENCE)
    expect(model.AI_ACTIONS.map((a) => [a.value, a.title, a.target]))
      .toEqual(Object.entries(backend.AI_ACTIONS.ACTIONS).map(([k, v]) => [k, v.title, v.target]))
    expect(model.AI_MAX_PROPOSALS).toBe(backend.AI_ACTIONS.MAX_PROPOSALS)
    expect(model.AI_ASK_ROLES.map((r) => r.value)).toEqual(backend.AI_ASK_ROLES)
    expect(model.AI_ASK).toEqual(backend.AI_ASK)
    for (const key of Object.keys(model.AI_ANALYSIS)) expect(model.AI_ANALYSIS[key]).toBe(backend.AI_ANALYSIS[key])
    expect(model.OUTPUT_KEY_PATTERN.source).toBe(backend.AI_ANALYSIS.OUTPUT_KEY_RE.source)
  })

  test('the investigation limits and stop reasons', () => {
    for (const key of Object.keys(model.AI_INVESTIGATION)) expect(model.AI_INVESTIGATION[key]).toEqual(backend.AI_INVESTIGATION[key])
    expect(Object.keys(model.AI_STOPPED_BY)).toEqual(backend.AI_INVESTIGATION.STOPPED_BY)
  })
})

describe('text helpers', () => {
  test('spenderText', () => {
    expect(model.spenderText({ source: 'automation', name: 'Triage' })).toBe('Automation: Triage')
    expect(model.spenderText({ source: 'ask', name: null })).toBe('Ask: Deleted user')
    expect(model.spenderText({ source: 'test', name: null })).toBe('Test button')
  })

  test('budgetText', () => {
    expect(model.budgetText(12300, 50000)).toBe(`${(12300).toLocaleString()} of ${(50000).toLocaleString()} tokens (25%)`)
    expect(model.budgetText(5, null)).toBe('5 tokens')
    expect(model.budgetText(900, 100)).toContain('(100%)')
  })

  test('aiRunText', () => {
    expect(model.aiRunText({ model: 'claude-opus-5-5', inputTokens: 10, outputTokens: 2, ms: 2500, truncated: true }))
      .toBe('claude-opus-5-5: 10 in, 2 out, 2.5 s, context cut to the size limit')
    expect(model.aiRunText(null)).toBe('')
    expect(model.aiRunText({ model: 'm', inputTokens: 1, outputTokens: 1, pseudonymized: { mac: 2, ip: 1 } }))
      .toBe('m: 1 in, 1 out, 3 addresses/names sent as tokens')
    expect(model.aiRunText({ model: 'm', inputTokens: 1000, outputTokens: 20, calls: 4, stoppedBy: 'turns' }))
      .toBe(`m: ${(1000).toLocaleString()} in, 20 out, 4 calls, stopped: round limit reached`)
    expect(model.aiRunText({ model: 'm', inputTokens: 1, outputTokens: 1, calls: 1, stoppedBy: 'done' })).toBe('m: 1 in, 1 out')
  })

  test('toolTrailText', () => {
    expect(model.toolTrailText([
      { turn: 1, tool: 'get_device', chars: 10 },
      { turn: 1, tool: 'device_history', chars: 20000, cut: true },
      { turn: 2, tool: 'get_device', chars: 12 },
      { turn: 2, tool: 'where_is', code: 'UNKNOWN_TOOL' }
    ])).toBe('get_device ×2, device_history (cut), where_is (UNKNOWN_TOOL)')
    expect(model.toolTrailText([])).toBe('no tools')
  })
})
