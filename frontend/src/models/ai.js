// Automation AI steps and Settings → AI (ROADMAP item 25 phase 2).
// Mirrors backend/src/constants/ai.js (tests/unit/ai-model.spec.js checks it).

export const AI_PROVIDERS = [
  { value: 'anthropic', title: 'Anthropic (Claude)' },
  { value: 'openai-compatible', title: 'OpenAI-compatible endpoint (Ollama, vLLM, …)' }
]

// Claude models NetHelper knows the request options of (backend ANTHROPIC_MODELS)
export const ANTHROPIC_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }
]

export const AI_EFFORTS = [
  { value: 'low', title: 'Low' },
  { value: 'medium', title: 'Medium' },
  { value: 'high', title: 'High' },
  { value: 'xhigh', title: 'Extra high' },
  { value: 'max', title: 'Max' }
]

// [min, max] of each number setting (backend AI_LIMITS)
export const AI_LIMITS = {
  maxOutputTokens: [256, 16000],
  maxContextChars: [2000, 400000],
  timeoutSeconds: [10, 600],
  concurrency: [1, 4],
  callsPerHour: [1, 1000],
  dailyTokenBudget: [1000, 1000000000],
  monthlyTokenBudget: [1000, 1000000000]
}

// What an AI Analyze step can send (backend AI_CONTEXT_SECTIONS)
export const AI_CONTEXT_SECTIONS = [
  { value: 'device', title: 'The device', hint: 'status, model, firmware, open alerts', dataClass: 'inventory' },
  { value: 'alert', title: 'The alert that started the run', hint: 'Alert trigger only', dataClass: 'inventory' },
  { value: 'history', title: 'The device\'s history', hint: 'ping and cloud status, restarts, backups', dataClass: 'inventory' },
  { value: 'activity', title: 'Recent activity', hint: 'the device\'s, or the fleet\'s when the run has no device', dataClass: 'inventory' },
  { value: 'fleet', title: 'Fleet summary and open alerts', hint: 'for a shift report', dataClass: 'inventory' },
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

// Same rule as the backend's OUTPUT_KEY_RE
export const OUTPUT_KEY_PATTERN = /^[a-z][a-z0-9_]{0,31}$/

// Fields a Step Output condition can test (backend AI_ANALYSIS.FIELDS)
export const STEP_OUTPUT_FIELDS = [
  { value: 'severity', title: 'Severity', ranked: ['info', 'warning', 'critical'] },
  { value: 'label', title: 'Label' },
  { value: 'confidence', title: 'Confidence', ranked: AI_CONFIDENCE },
  { value: 'summary', title: 'Summary' }
]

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
  const seconds = ai.ms ? `, ${(ai.ms / 1000).toFixed(1)} s` : ''
  return `${ai.model}: ${tokens}${seconds}${ai.truncated ? ', context cut to the size limit' : ''}`
}
