// Automation AI steps and Settings → AI (ROADMAP item 25 phases 2 and 3).
// Mirrors backend/src/constants/ai.js (tests/unit/ai-model.spec.js checks it).

import { DATA_CLASSES } from '@/models/api-tokens'

export const AI_PROVIDERS = [
  { value: 'anthropic', title: 'Anthropic (Claude)' },
  { value: 'openai-compatible', title: 'OpenAI-compatible endpoint (Ollama, vLLM, …)' }
]

// Claude models NetHelper knows the request options of (backend ANTHROPIC_MODELS)
export const ANTHROPIC_MODELS = [
  { id: 'claude-opus-5-6', label: 'Claude Opus 5.6' },
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }
]

// Shown under the models in Settings → AI while one of them is picked
const RETENTION_MODELS = ['claude-opus-5-6']
export function retentionNote(models) {
  if (!models.some((m) => RETENTION_MODELS.includes(m))) return ''
  return 'Claude Opus 5.6 needs your Anthropic organization to allow 30-day data retention. If yours keeps no data (zero data retention), pick Claude Opus 5.5.'
}

export const AI_EFFORTS = [
  { value: 'low', title: 'Low' },
  { value: 'medium', title: 'Medium' },
  { value: 'high', title: 'High' },
  { value: 'xhigh', title: 'Extra high' },
  { value: 'max', title: 'Max' }
]

// [min, max] of each number setting (backend AI_LIMITS)
export const AI_LIMITS = {
  maxOutputTokens: [256, 32000],
  maxContextChars: [2000, 400000],
  timeoutSeconds: [10, 600],
  concurrency: [1, 4],
  callsPerHour: [1, 1000],
  dailyTokenBudget: [1000, 1000000000],
  monthlyTokenBudget: [1000, 1000000000],
  askQuestionsPerDay: [1, 1000],
  automationRunsPerDay: [1, 10000],
  automationShare: [0, 90]
}

// What Settings → AI may allow the model (backend AI_DATA_CLASSES); metrics opens no tool
export const AI_DATA_CLASSES = DATA_CLASSES.filter((c) => c.value !== 'metrics')

// What an AI Analyze step can send (backend AI_CONTEXT_SECTIONS)
export const AI_CONTEXT_SECTIONS = [
  { value: 'device', title: 'The device', hint: 'status, model, firmware, open alerts', dataClass: 'inventory' },
  { value: 'alert', title: 'The alert that started the run', hint: 'Alert trigger only', dataClass: 'inventory' },
  { value: 'history', title: 'The device\'s history', hint: 'ping and cloud status, restarts, backups', dataClass: 'inventory' },
  { value: 'activity', title: 'Recent activity', hint: 'the device\'s, or the fleet\'s when the run has no device', dataClass: 'inventory' },
  { value: 'fleet', title: 'Fleet summary and open alerts', hint: 'for a shift report', dataClass: 'inventory' },
  { value: 'checks', title: 'Service checks', hint: 'the device\'s, or all of them when the run has no device', dataClass: 'inventory' },
  { value: 'neighbors', title: 'LLDP/CDP neighbors', hint: 'needs the network class', dataClass: 'network' },
  { value: 'config-diff', title: 'The config change', hint: 'scrubbed diff; needs the config class', dataClass: 'config' }
]

export const AI_HISTORY_RANGES = [
  { value: '24h', title: 'Last 24 hours' },
  { value: '7d', title: 'Last 7 days' },
  { value: '30d', title: 'Last 30 days' }
]

export const AI_MODEL_TIERS = [
  { value: 'default', title: 'Main model' },
  { value: 'fast', title: 'Fast model (cheaper)' }
]

export const AI_CONFIDENCE = ['low', 'medium', 'high']

export const AI_ANALYSIS = {
  MAX_LABELS: 12,
  MAX_LABEL_LENGTH: 40,
  MAX_PROMPT_CHARS: 4000,
  DEFAULT_COOLDOWN_MINUTES: 15,
  MAX_COOLDOWN_MINUTES: 1440
}

// The AI Investigate step's limits (backend AI_INVESTIGATION)
export const AI_INVESTIGATION = {
  TURNS: [1, 20],
  DEFAULT_TURNS: 8,
  RUN_TOKENS: [20000, 2000000],
  DEFAULT_RUN_TOKENS: 200000,
  TIMEOUT_MINUTES: [1, 30],
  DEFAULT_TIMEOUT_MINUTES: 5,
  MAX_CALLS_PER_TURN: 6
}

// Why an investigation stopped (backend AI_INVESTIGATION.STOPPED_BY)
export const AI_STOPPED_BY = {
  done: 'the model had enough',
  turns: 'round limit reached',
  tokens: 'token budget nearly spent',
  time: 'time limit near',
  data: 'data limit reached'
}

// The automation steps that ask the model (their answers feed Step Output conditions)
export const AI_STEP_TYPES = ['ai-analyze', 'ai-investigate']

// Same rule as the backend's OUTPUT_KEY_RE
export const OUTPUT_KEY_PATTERN = /^[a-z][a-z0-9_]{0,31}$/

// Fields a Step Output condition can test (backend AI_ANALYSIS.FIELDS)
export const STEP_OUTPUT_FIELDS = [
  { value: 'severity', title: 'Severity', ranked: ['info', 'warning', 'critical'] },
  { value: 'label', title: 'Label' },
  { value: 'confidence', title: 'Confidence', ranked: AI_CONFIDENCE },
  { value: 'summary', title: 'Summary' },
  { value: 'proposalCount', title: 'Number of proposed actions', number: true }
]

// Actions an AI step may propose (backend AI_ACTIONS). They run only in a
// Carry Out Proposals step behind a User Approval's approved output.
export const AI_ACTIONS = [
  { value: 'acknowledge-alert', title: 'Acknowledge an alert', target: 'alert' },
  { value: 'read-ports', title: 'Read a switch\'s connected devices now', target: 'device' },
  { value: 'backup', title: 'Back up a device\'s configuration now', target: 'device' }
]
export const AI_MAX_PROPOSALS = 3

// Who may use the Ask panel (backend AI_ASK_ROLES; Settings → AI askMinRole)
export const AI_ASK_ROLES = [
  { value: 'off', title: 'No one (panel off)' },
  { value: 'viewer', title: 'Everyone (viewers too)' },
  { value: 'operator', title: 'Operators and admins' },
  { value: 'admin', title: 'Admins only' }
]

// The Ask panel's per-question limits (backend AI_ASK)
export const AI_ASK = {
  MAX_QUESTION_CHARS: 2000,
  MAX_HISTORY: 6,
  MAX_HISTORY_ANSWER_CHARS: 1500,
  MAX_ANSWER_CHARS: 6000,
  TURNS: 8,
  RUN_TOKENS: 150000,
  TIMEOUT_MINUTES: 3,
  KEEP_MINUTES: 60
}

// Why the Ask panel is not available (ask.service.js availability reasons)
export const ASK_UNAVAILABLE = {
  'not-configured': 'No AI provider is set up (Settings → AI).',
  disabled: 'AI is turned off in Settings → AI.',
  off: 'The Ask panel is turned off in Settings → AI.',
  role: 'Your role may not use the Ask panel.'
}

/** One proposal as a line, as the backend's {{steps.<name>.proposals}} renders it. */
export function proposalText(p) {
  const what = {
    'acknowledge-alert': `Acknowledge the alert "${p.targetName}"`,
    'read-ports': `Read the connected devices of ${p.targetName} now`,
    backup: `Back up the configuration of ${p.targetName} now`
  }[p.action] || `${p.action} ${p.targetName}`
  return p.reason ? `${what}: ${p.reason}` : what
}

export const RANKED_OPERATORS = [
  { title: 'Is', value: '=' },
  { title: 'Is not', value: '!=' },
  { title: 'At least', value: '>=' },
  { title: 'At most', value: '<=' }
]

export const TEXT_OPERATORS = [
  { title: 'Is', value: '=' },
  { title: 'Is not', value: '!=' },
  { title: 'Contains', value: 'contains' }
]

// Who spent it when the ledger has no name to show (usage.js spenders())
const SPENDER_FALLBACK = {
  automation: 'Deleted automation',
  ask: 'Deleted user',
  test: 'Test button',
  other: 'Before this was recorded'
}

/** "Automation: Triage", "Ask: Ana", "Test button" for a row of the usage card. */
export function spenderText({ source, name }) {
  const label = name || SPENDER_FALLBACK[source] || source
  if (source === 'automation') return `Automation: ${label}`
  return source === 'ask' ? `Ask: ${label}` : label
}

const fmt = (n) => Number(n || 0).toLocaleString()

/** "12,300 of 50,000 tokens (25%)", or "12,300 tokens" without a budget. */
export function budgetText(used, budget) {
  if (!budget) return `${fmt(used)} tokens`
  const pct = Math.min(100, Math.round((used / budget) * 100))
  return `${fmt(used)} of ${fmt(budget)} tokens (${pct}%)`
}

/** One line for a step's AI record in run history. */
export function aiRunText(ai) {
  if (!ai) return ''
  const tokens = `${fmt(ai.inputTokens)} in, ${fmt(ai.outputTokens)} out`
  const calls = ai.calls > 1 ? `, ${ai.calls} calls` : ''
  const seconds = ai.ms ? `, ${(ai.ms / 1000).toFixed(1)} s` : ''
  const stopped = ai.stoppedBy && ai.stoppedBy !== 'done' ? `, stopped: ${AI_STOPPED_BY[ai.stoppedBy] || ai.stoppedBy}` : ''
  const hidden = Object.values(ai.pseudonymized || {}).reduce((a, b) => a + b, 0)
  const pseudo = hidden ? `, ${hidden} address${hidden === 1 ? '' : 'es'}/name${hidden === 1 ? '' : 's'} sent as tokens` : ''
  return `${ai.model}: ${tokens}${calls}${seconds}${ai.truncated ? ', context cut to the size limit' : ''}${stopped}${pseudo}`
}

/**
 * The tools an investigation called, in order of first use:
 * "get_device ×2, device_history (cut), where_is (UNKNOWN_TOOL)".
 */
export function toolTrailText(tools = []) {
  const byName = new Map()
  for (const t of tools) {
    const entry = byName.get(t.tool) || { count: 0, cut: false, codes: new Set() }
    entry.count += 1
    if (t.cut) entry.cut = true
    if (t.code) entry.codes.add(t.code)
    byName.set(t.tool, entry)
  }
  const parts = [...byName].map(([name, e]) => {
    const notes = [...(e.cut ? ['cut'] : []), ...e.codes]
    return `${name}${e.count > 1 ? ` ×${e.count}` : ''}${notes.length ? ` (${notes.join(', ')})` : ''}`
  })
  return parts.join(', ') || 'no tools'
}
