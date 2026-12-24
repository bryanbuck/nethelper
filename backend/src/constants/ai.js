/**
 * LLM integration (ROADMAP item 25): what an MCP client or a model may read.
 * Mirrored by frontend/src/models/api-tokens.js (parity-tested).
 *
 * Data classes, in rising order of sensitivity. Every tool in the registry
 * declares one; a token (later an LLM provider config) lists the classes it
 * may use, and tools outside them are not offered at all.
 *   inventory  device names, models, platforms, status, alerts, activity
 *   metrics    scrape GET /metrics (services/metrics/metrics.service.js):
 *              device status, ping, backup and alert figures, as Prometheus
 *              text for a monitoring tool; on its own it offers no MCP tool,
 *              and no other class opens /metrics, so a token kept in a
 *              scraper's config is good for nothing else
 *   network    topology, neighbors, VLANs/VXLAN, port state, PoE, STP
 *   identity   who is on the network: client MACs, IPs, hostnames, usernames
 *   config     configuration text and diffs, always scrubbed of secrets
 *              (utils/config-scrub.js); granted only by an admin, and only
 *              honored while the token's role may read backup contents
 * Credentials and secrets are in no class: no tool returns them.
 */

const DATA_CLASSES = ['inventory', 'metrics', 'network', 'identity', 'config'];

// What Settings → AI may allow a model: `metrics` opens no tool.
const AI_DATA_CLASSES = DATA_CLASSES.filter((c) => c !== 'metrics');

// What a user may pick for their own token; config is added by an admin.
const SELF_SERVICE_DATA_CLASSES = ['inventory', 'metrics', 'network', 'identity'];

// Roles that may read config contents (the same gate as backup content).
const CONFIG_ROLES = ['admin', 'operator'];

const ROLE_RANK = { viewer: 0, operator: 1, admin: 2 };

const API_TOKEN = {
  PREFIX: 'nh_',
  // Characters after the prefix shown to tell tokens apart.
  DISPLAY_CHARS: 6,
  MAX_PER_USER: 20,
  MAX_NAME_LENGTH: 60,
  DEFAULT_EXPIRY_DAYS: 90,
  MAX_EXPIRY_DAYS: 365,
  // lastUsedAt is written at most this often per token.
  TOUCH_INTERVAL_MS: 60 * 1000,
};

/**
 * The LLM provider automation AI steps call (Settings → AI, services/ai/).
 * Mirrored by frontend/src/models/ai.js (parity-tested).
 */
const AI_PROVIDERS = ['anthropic', 'openai-compatible'];

// Claude models NetHelper knows the request options of: `effort` is sent
// only where the model takes it, server-side refusal fallbacks only where the
// model has them. Any other model id is called without either.
// Claude Opus 5.6 needs 30-day data retention at Anthropic, so an organization
// under zero data retention gets an error from it (Settings → AI says so).
const ANTHROPIC_MODELS = [
  { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', effort: true, fallbacks: true },
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', effort: true, fallbacks: true },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', effort: true, fallbacks: true },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', effort: true, fallbacks: true },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', effort: true, fallbacks: false },
];

const AI_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const AI_DEFAULTS = {
  provider: 'anthropic',
  model: 'claude-opus-5-6',
  fastModel: 'claude-sonnet-5-6',
  effort: 'medium',
  // The model's thinking counts toward the output and the time.
  maxOutputTokens: 16000,
  maxContextChars: 60000,
  timeoutSeconds: 300,
  concurrency: 1,
  callsPerHour: 30,
  // Off only when an admin picks "no limit" (null).
  dailyTokenBudget: 500000,
  monthlyTokenBudget: 5000000,
  askQuestionsPerDay: 20,
  automationRunsPerDay: 50,
  automationShare: 30,
  dataClasses: ['inventory', 'network'],
  askMinRole: 'operator',
  pseudonymize: true,
};

// Share of a token budget at which `ai.budget-low` is raised.
const AI_BUDGET_WARN_AT = 0.8;

// [min, max] of each number setting.
const AI_LIMITS = {
  maxOutputTokens: [256, 32000],
  maxContextChars: [2000, 400000],
  timeoutSeconds: [10, 600],
  concurrency: [1, 4],
  callsPerHour: [1, 1000],
  dailyTokenBudget: [1000, 1000000000],
  monthlyTokenBudget: [1000, 1000000000],
  askQuestionsPerDay: [1, 1000],
  automationRunsPerDay: [1, 10000],
  automationShare: [0, 90],
};

// What an AI Analyze step can put in front of the model, each read through a
// tool of the registry (so the provider's data classes, scope and audit
// apply). `dataClass` is the class the section needs.
const AI_CONTEXT_SECTIONS = {
  device: { dataClass: 'inventory', needsDevice: true },
  alert: { dataClass: 'inventory', needsAlert: true },
  history: { dataClass: 'inventory', needsDevice: true },
  activity: { dataClass: 'inventory' },
  fleet: { dataClass: 'inventory' },
  checks: { dataClass: 'inventory' },
  neighbors: { dataClass: 'network', needsDevice: true },
  'config-diff': { dataClass: 'config', needsDevice: true },
};
const AI_HISTORY_RANGES = ['24h', '7d', '30d'];

// The AI Analyze step's answer (services/ai/analyze.js).
const AI_ANALYSIS = {
  CONFIDENCE: ['low', 'medium', 'high'],
  MAX_LABELS: 12,
  MAX_LABEL_LENGTH: 40,
  MAX_SUMMARY_CHARS: 1500,
  MAX_FINDINGS: 6,
  MAX_FINDING_CHARS: 300,
  MAX_PROMPT_CHARS: 4000,
  OUTPUT_KEY_RE: /^[a-z][a-z0-9_]{0,31}$/,
  DEFAULT_COOLDOWN_MINUTES: 15,
  MAX_COOLDOWN_MINUTES: 1440,
  // Fields a Step Output condition can test.
  FIELDS: ['severity', 'label', 'confidence', 'summary', 'proposalCount'],
};

// Actions an AI step may propose (ROADMAP item 25 phase 4b,
// services/ai/actions.js). A proposal does nothing by itself: a Carry Out
// Proposals step runs it, and only on the approved branch of a User
// Approval step that comes after the AI step. All are NetHelper-side
// operations an operator can do by hand; nothing writes to a device or a
// cloud. `target` is what the model names: a device, or an alert by id.
const AI_ACTIONS = {
  ACTIONS: {
    'acknowledge-alert': { target: 'alert', title: 'Acknowledge an alert' },
    'read-ports': { target: 'device', title: 'Read a switch\'s connected devices now' },
    backup: { target: 'device', title: 'Back up a device\'s configuration now' },
  },
  MAX_PROPOSALS: 3,
  MAX_REASON_CHARS: 300,
  MAX_TARGET_CHARS: 200,
};

// The AI Investigate step (services/ai/investigate.js): a bounded loop in
// which the model calls the registry's read-only tools, then reports. The
// step sets its own limits within these ranges; Settings → AI's budgets,
// hourly cap, kill switch and per-call limits apply to every call it makes,
// and `maxContextChars` caps everything the tools return in one run.
const AI_INVESTIGATION = {
  TURNS: [1, 20],
  DEFAULT_TURNS: 8,
  RUN_TOKENS: [20000, 2000000],
  DEFAULT_RUN_TOKENS: 200000,
  TIMEOUT_MINUTES: [1, 30],
  DEFAULT_TIMEOUT_MINUTES: 5,
  // At this share of the token budget or the time limit the step stops
  // investigating and asks for the report, so the report still fits.
  SOFT_LIMIT: 0.8,
  MAX_CALLS_PER_TURN: 6,
  MAX_RESULT_CHARS: 20000,
  MAX_REPORT_CHARS: 6000,
  // Why an investigation stopped (run history `ai.stoppedBy`).
  STOPPED_BY: ['done', 'turns', 'tokens', 'time', 'data'],
  // Tool calls kept in run history (names and sizes only).
  MAX_TRAIL: 60,
};

// The Ask panel (services/ai/ask.service.js, ROADMAP item 25 phase 4c): a
// question from the signed-in user, answered by the Investigate loop with
// that user's own role, inside Settings → AI's data classes, device scope
// and budgets. `askMinRole` in Settings → AI says who may ask ('off' = no one).
const AI_ASK_ROLES = ['off', 'viewer', 'operator', 'admin'];
const AI_ASK = {
  MAX_QUESTION_CHARS: 2000,
  // Earlier questions and answers sent along as context (text only).
  MAX_HISTORY: 6,
  MAX_HISTORY_ANSWER_CHARS: 1500,
  MAX_ANSWER_CHARS: 6000,
  TURNS: 8,
  RUN_TOKENS: 150000,
  TIMEOUT_MINUTES: 3,
  // A finished question is kept this long for GET /ai/ask/:id.
  KEEP_MINUTES: 60,
};

module.exports = {
  DATA_CLASSES,
  AI_DATA_CLASSES,
  SELF_SERVICE_DATA_CLASSES,
  CONFIG_ROLES,
  ROLE_RANK,
  API_TOKEN,
  AI_PROVIDERS,
  ANTHROPIC_MODELS,
  AI_EFFORTS,
  AI_DEFAULTS,
  AI_LIMITS,
  AI_BUDGET_WARN_AT,
  AI_CONTEXT_SECTIONS,
  AI_HISTORY_RANGES,
  AI_ANALYSIS,
  AI_INVESTIGATION,
  AI_ACTIONS,
  AI_ASK_ROLES,
  AI_ASK,
};
