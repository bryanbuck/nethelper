/**
 * Usage control for automation AI steps (ROADMAP item 25): every model call
 * goes through `gate()` (a step's first) or `admit()` (each further call of
 * an AI Investigate step) here, which apply, in order:
 *
 *   kill switch   Settings → AI `enabled`
 *   budgets       daily and monthly tokens (input + output), from the
 *                 `AiUsage` ledger, so they survive a restart. Checked before
 *                 a call: one call can overshoot by at most its own size.
 *   hourly cap    `callsPerHour` model calls in any 60 minutes (in memory)
 *   fair shares   the spender (`who`): questions per person a day, AI steps
 *                 per automation a day, and the Ask panel stays out of the
 *                 `automationShare` percent of the budgets and hourly cap
 *                 kept for automations
 *   concurrency   at most `concurrency` calls at once; the rest wait, and
 *                 the switch and budgets are checked again when one's turn
 *                 comes
 *
 * Turning AI off also aborts what is running (`configChanged()`).
 *
 * and `record()` adds what a call spent to the ledger (one row per UTC day,
 * model and spender). Cooldowns (per automation, step and device) keep a flapping
 * trigger from paying for the same analysis again and again; one that failed
 * after spending tokens cools down too (`cooldownAfterFailure()`).
 *
 * Alerts: `ai.budget-low` (subject daily|monthly) from 80% of a budget and
 * `ai.budget-exhausted` once it is spent, kept in step after every call and
 * before the next; `ai.provider-failed` when the
 * provider refuses the key or can't be reached, cleared by the next success.
 *
 * In memory (hourly window, waiters, cooldowns): single instance, like the
 * live monitor.
 */

const { getPrisma } = require('../../config/database');
const logger = require('../../utils/logger');
const { AI_BUDGET_WARN_AT } = require('../../constants/ai');

const HOUR_MS = 60 * 60 * 1000;
const PROVIDER_ALERT_CODES = new Set(['AUTH', 'UNAVAILABLE', 'TIMEOUT']);

class AiLimitError extends Error {
  /** code: DISABLED | NOT_CONFIGURED | CHANGED | BUDGET | RATE_CAP | DAILY_LIMIT | CANCELLED */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const state = {
  calls: [], // { at, source } of calls in the last hour
  inFlight: 0,
  waiters: [], // { resolve, reject }
  held: new Set(), // { abort, stopped } of every step past admit(), waiting or running
  cooldowns: new Map(), // key → until (ms)
  lastSuccessAt: null,
  lastError: null, // { at, code, message }
};

const alerts = () => require('../alert.service');

function dayOf(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function monthStart(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

/** The ledger's rows of this month (UTC). */
const monthRows = (now = new Date()) => getPrisma().aiUsage.findMany({ where: { day: { gte: monthStart(now) } } });

const isToday = (row, now = new Date()) => new Date(row.day).getTime() === dayOf(now).getTime();
const isBy = (row, { source, id }) => row.source === source && row.sourceId === String(id ?? '');
const tokensOf = (rows) => rows.reduce((n, r) => n + r.inputTokens + r.outputTokens, 0);

/** AI steps or questions `who` started today. */
const runsToday = (rows, who) => rows.filter((r) => isToday(r) && isBy(r, who)).reduce((n, r) => n + (r.runs || 0), 0);

/** Tokens and calls today and this month (UTC), all models together. */
function totals(rows, now = new Date()) {
  const sum = (list) => list.reduce((acc, r) => ({
    calls: acc.calls + r.calls,
    failures: acc.failures + r.failures,
    inputTokens: acc.inputTokens + r.inputTokens,
    outputTokens: acc.outputTokens + r.outputTokens,
    tokens: acc.tokens + r.inputTokens + r.outputTokens,
  }), { calls: 0, failures: 0, inputTokens: 0, outputTokens: 0, tokens: 0 });
  return {
    today: sum(rows.filter((r) => isToday(r, now))),
    month: sum(rows),
    byModel: Object.values(rows.filter((r) => r.calls).reduce((acc, r) => {
      const m = acc[r.model] || { model: r.model, calls: 0, tokens: 0 };
      m.calls += r.calls;
      m.tokens += r.inputTokens + r.outputTokens;
      acc[r.model] = m;
      return acc;
    }, {})),
  };
}

function pruneCalls(now = Date.now()) {
  while (state.calls.length && state.calls[0].at <= now - HOUR_MS) state.calls.shift();
}

/** Keep the budget alerts in step with what is spent. Returns the periods as [period, budget, used]. */
function budgetState(config, rows) {
  const { today, month } = totals(rows);
  const periods = [
    ['daily', config.dailyTokenBudget, today.tokens],
    ['monthly', config.monthlyTokenBudget, month.tokens],
  ].filter(([, budget]) => budget);
  for (const [period, budget, used] of periods) {
    const when = period === 'daily' ? 'today (UTC)' : 'this month (UTC)';
    const spent = used >= budget;
    const low = !spent && used >= budget * AI_BUDGET_WARN_AT;
    if (spent) {
      alerts().raise('ai.budget-exhausted', {
        subjectKey: period,
        title: `AI ${period} token budget spent`,
        message: `AI used ${used} of the ${budget} tokens allowed ${when}; AI steps and questions fail until the budget resets or is raised in Settings → AI.`,
        data: { period, budget, used },
      }, { bump: false });
    } else alerts().clear('ai.budget-exhausted', { subjectKey: period });
    if (low) {
      alerts().raise('ai.budget-low', {
        subjectKey: period,
        title: `AI ${period} token budget nearly spent`,
        message: `AI used ${used} of the ${budget} tokens allowed ${when} (${Math.floor((used / budget) * 100)}%). At 100% AI steps and questions fail until the budget resets or is raised in Settings → AI.`,
        data: { period, budget, used },
      }, { bump: false });
    } else alerts().clear('ai.budget-low', { subjectKey: period });
  }
  return periods;
}

/** The part of a limit the Ask panel may use: what isn't kept for automations. */
const askPart = (limit, config) => Math.max(1, Math.floor((limit * (100 - (config.automationShare || 0))) / 100));

function checkBudgets(config, rows, who) {
  const periods = budgetState(config, rows);
  const spent = periods.find(([, budget, used]) => used >= budget);
  if (spent) throw new AiLimitError('BUDGET', `The AI ${spent[0]} token budget is spent (${spent[2]} of ${spent[1]})`);
  if (who?.source !== 'ask' || !config.automationShare) return;
  const asked = rows.filter((r) => r.source === 'ask');
  for (const [period, budget] of periods) {
    const used = tokensOf(period === 'daily' ? asked.filter((r) => isToday(r)) : asked);
    const part = askPart(budget, config);
    if (used >= part) throw new AiLimitError('BUDGET', `Questions have used their part of the AI ${period} token budget (${used} of ${part}); the rest is kept for automations (Settings → AI)`);
  }
}

const dailyLimit = (config, who) => ({ ask: config.askQuestionsPerDay, automation: config.automationRunsPerDay }[who?.source] || null);

/** One person's questions, or one automation's AI steps, a day. */
function checkDailyLimit(config, rows, who) {
  const limit = dailyLimit(config, who);
  if (!limit || runsToday(rows, who) < limit) return;
  throw new AiLimitError('DAILY_LIMIT', who.source === 'ask'
    ? `You have asked your ${limit} questions for today; it starts over at midnight UTC (Settings → AI)`
    : `This automation has run its ${limit} AI steps for today; it starts over at midnight UTC (Settings → AI)`);
}

/** Questions this person may still ask today, or null without a limit. */
async function questionsLeft(config, userId) {
  if (!config?.askQuestionsPerDay) return null;
  return Math.max(0, config.askQuestionsPerDay - runsToday(await monthRows(), { source: 'ask', id: userId }));
}

/** Take a slot, or wait for one. Resolves to whether it had to wait. */
function acquire(limit, signal) {
  if (state.inFlight < limit) {
    state.inFlight += 1;
    return Promise.resolve(false);
  }
  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject, limit };
    state.waiters.push(waiter);
    signal?.addEventListener?.('abort', () => {
      const i = state.waiters.indexOf(waiter);
      if (i >= 0) {
        state.waiters.splice(i, 1);
        reject(new AiLimitError('CANCELLED', 'The run was cancelled'));
      }
    }, { once: true });
  });
}

function release() {
  const next = state.waiters[0];
  if (next && state.inFlight - 1 < next.limit) {
    state.waiters.shift();
    next.resolve(true); // the slot passes to the waiter
    return;
  }
  state.inFlight = Math.max(0, state.inFlight - 1);
}

function checkSwitch(config) {
  if (!config) throw new AiLimitError('NOT_CONFIGURED', 'No AI provider is set up (Settings → AI)');
  if (!config.enabled) throw new AiLimitError('DISABLED', 'AI steps are turned off (Settings → AI)');
}

/** After waiting for a slot: the settings as they are now, if they still allow the call. */
async function readmit(config, who) {
  const now = await require('./ai-config.service').current();
  checkSwitch(now);
  // The step already picked its model from the old settings.
  if (['provider', 'baseUrl', 'model', 'fastModel'].some((k) => (now[k] ?? null) !== (config[k] ?? null))) {
    throw new AiLimitError('CHANGED', 'The AI provider or model was changed (Settings → AI) while this waited its turn');
  }
  checkBudgets(now, await monthRows(), who);
  return now;
}

/**
 * The kill switch, budgets and hourly cap for one model call, which is then
 * counted. `gate()` admits a step's first call; a step that makes more (AI
 * Investigate) admits each further one with the settings as they are now,
 * so turning AI off or a spent budget stops it between calls.
 */
async function admit(config, who, { first = false } = {}) {
  checkSwitch(config);
  const rows = await monthRows();
  checkBudgets(config, rows, who);
  if (first) checkDailyLimit(config, rows, who);
  pruneCalls();
  if (state.calls.length >= config.callsPerHour) {
    throw new AiLimitError('RATE_CAP', `The AI call cap is reached (${config.callsPerHour} an hour, Settings → AI)`);
  }
  if (who?.source === 'ask' && config.automationShare) {
    const part = askPart(config.callsPerHour, config);
    if (state.calls.filter((c) => c.source === 'ask').length >= part) {
      throw new AiLimitError('RATE_CAP', `Questions have used their part of the AI call cap (${part} an hour); the rest is kept for automations (Settings → AI)`);
    }
  }
  state.calls.push({ at: Date.now(), source: who?.source || 'other' }); // counted from the start, so waiting calls count too
}

/**
 * Run `fn(config)` (one model call, or one step's calls) under the limits:
 * the first call is admitted and the step holds one of the concurrent slots
 * until `fn` returns. Throws AiLimitError
 * when a limit refuses it.
 * @param {Object} config  the provider config in the clear (ai-config.service current())
 * @param {(config) => Promise} fn
 * @param {{ who: { source, id }, model?: string, signal?: AbortSignal, abort?: () => void }} options
 *   `who` spends it: source 'automation' or 'ask', and that id. `signal` is
 *   the step's own; `abort` fires it, when AI is turned off meanwhile
 */
async function gate(config, fn, { who, model, signal, abort } = {}) {
  await admit(config, who, { first: true });
  await addToLedger(model || config.model, who, { runs: 1 });
  const held = { abort, stopped: false };
  state.held.add(held);
  try {
    const waited = await acquire(config.concurrency, signal);
    try {
      return await fn(waited ? await readmit(config, who) : config);
    } finally {
      release();
    }
  } catch (error) {
    if (held.stopped) throw new AiLimitError('DISABLED', 'AI was turned off (Settings → AI) while this was running');
    throw error;
  } finally {
    state.held.delete(held);
  }
}

/**
 * `ask()`, and once more when the model missed the answer's format (LlmError
 * SCHEMA), if the limits as they are now still allow a call.
 * @param {() => Promise} ask  one model call that records what it spent
 * @param {{ source, id }} who
 * @param {() => Promise} [allowed]  the caller's own check before a further call
 */
async function askTwice(ask, who, allowed) {
  try {
    return await ask();
  } catch (error) {
    if (error.code !== 'SCHEMA') throw error;
    await (allowed ? allowed() : admit(await require('./ai-config.service').current(), who));
    return ask();
  }
}

/** Add to the ledger row of today, `model` and `who`. Never throws. */
async function addToLedger(model, who, counts) {
  const key = { day: dayOf(), model: model || 'unknown', source: who?.source || 'other', sourceId: String(who?.id ?? '') };
  try {
    await getPrisma().aiUsage.upsert({
      where: { day_model_source_sourceId: key },
      create: { ...key, ...counts },
      update: Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, { increment: n }])),
    });
  } catch (err) {
    logger.error('AI usage not recorded', { error: err.message });
  }
}

/** Add one call to the ledger and keep the provider alert in step. Never throws. */
async function record({ model, usage, ok, error, who }) {
  const inputTokens = usage?.inputTokens || 0;
  const outputTokens = usage?.outputTokens || 0;
  await addToLedger(model, who, { calls: 1, failures: ok ? 0 : 1, inputTokens, outputTokens });
  if (inputTokens + outputTokens > 0) {
    try {
      const config = await require('./ai-config.service').current();
      if (config) budgetState(config, await monthRows());
    } catch (err) {
      logger.warn('AI budget alerts not updated', { error: err.message });
    }
  }
  if (ok) {
    state.lastSuccessAt = new Date();
    alerts().clear('ai.provider-failed', { subjectKey: 'provider' });
  } else if (error) {
    state.lastError = { at: new Date(), code: error.code || 'FAILED', message: error.message };
    if (PROVIDER_ALERT_CODES.has(error.code)) {
      alerts().raise('ai.provider-failed', {
        subjectKey: 'provider',
        title: 'AI provider call failed',
        message: `${error.message}. AI steps fail until the provider answers again (Settings → AI).`,
        data: { code: error.code },
      });
    }
  }
}

function cooldownKey({ automationId, nodeId, deviceId }) {
  return `${automationId}:${nodeId}:${deviceId || 'none'}`;
}

/** When the step may call again (ms), or null when it may now. */
function cooldownUntil(key, now = Date.now()) {
  const until = state.cooldowns.get(key);
  if (!until) return null;
  if (until <= now) {
    state.cooldowns.delete(key);
    return null;
  }
  return until;
}

function startCooldown(key, minutes, now = Date.now()) {
  if (!minutes) return;
  state.cooldowns.set(key, now + minutes * 60 * 1000);
  if (state.cooldowns.size > 5000) {
    for (const [k, until] of state.cooldowns) if (until <= now) state.cooldowns.delete(k);
  }
}

/**
 * A step failed. When its calls spent tokens it cools down like one that
 * worked, so a flapping trigger can't pay for the same failure again and
 * again; stopping it (a person, or AI turned off) or a call that cost nothing
 * (a refused key, a limit) doesn't.
 */
function cooldownAfterFailure(key, minutes, error, tokens) {
  if (tokens > 0 && !['CANCELLED', 'DISABLED'].includes(error?.code)) startCooldown(key, minutes);
}

/**
 * Settings were saved or removed: drop alerts that described the old
 * settings, and with AI now off stop what is waiting or running.
 */
function configChanged({ enabled = true } = {}) {
  if (!enabled) {
    for (const held of state.held) {
      held.stopped = true;
      held.abort?.();
    }
  }
  alerts().clear('ai.provider-failed', { subjectKey: 'provider' });
  alerts().clear('ai.budget-exhausted', { subjectKey: 'daily' });
  alerts().clear('ai.budget-exhausted', { subjectKey: 'monthly' });
  alerts().clear('ai.budget-low', { subjectKey: 'daily' });
  alerts().clear('ai.budget-low', { subjectKey: 'monthly' });
  state.lastError = null;
}

const TOP_SPENDERS = 10;

/** This month's biggest spenders, by name, for Settings → AI. */
async function spenders() {
  const by = new Map();
  for (const row of await monthRows()) {
    // One line for the Test button, whoever pressed it.
    const id = row.source === 'test' ? '' : row.sourceId;
    const key = `${row.source}:${id}`;
    const entry = by.get(key) || { source: row.source, id, runs: 0, calls: 0, tokens: 0, runsToday: 0, tokensToday: 0 };
    const tokens = row.inputTokens + row.outputTokens;
    entry.runs += row.runs || 0;
    entry.calls += row.calls;
    entry.tokens += tokens;
    if (isToday(row)) {
      entry.runsToday += row.runs || 0;
      entry.tokensToday += tokens;
    }
    by.set(key, entry);
  }
  const all = [...by.values()].filter((s) => s.tokens || s.runs).sort((a, b) => b.tokens - a.tokens || b.runs - a.runs);
  const top = all.slice(0, TOP_SPENDERS);
  const ids = (source) => top.filter((s) => s.source === source).map((s) => s.id);
  const [automations, users] = await Promise.all([
    getPrisma().automation.findMany({ where: { id: { in: ids('automation') } }, select: { id: true, name: true } }),
    getPrisma().user.findMany({ where: { id: { in: ids('ask') } }, select: { id: true, name: true, email: true } }),
  ]);
  const names = new Map([...automations.map((a) => [a.id, a.name]), ...users.map((u) => [u.id, u.name || u.email])]);
  return { spenders: top.map((s) => ({ ...s, name: names.get(s.id) || null })), moreSpenders: all.length - top.length };
}

/** For Settings → AI and System Status. */
async function stats(config) {
  pruneCalls();
  const sums = totals(await monthRows());
  return {
    enabled: Boolean(config?.enabled),
    provider: config?.provider || null,
    model: config?.model || null,
    today: sums.today,
    month: sums.month,
    byModel: sums.byModel,
    budgets: { daily: config?.dailyTokenBudget ?? null, monthly: config?.monthlyTokenBudget ?? null },
    lastHour: { calls: state.calls.length, cap: config?.callsPerHour ?? null },
    inFlight: state.inFlight,
    waiting: state.waiters.length,
    cooldowns: [...state.cooldowns.values()].filter((until) => until > Date.now()).length,
    lastSuccessAt: state.lastSuccessAt,
    lastError: state.lastError,
  };
}

/** Tests only. */
function reset() {
  state.calls = [];
  state.inFlight = 0;
  state.waiters = [];
  state.held.clear();
  state.cooldowns.clear();
  state.lastSuccessAt = null;
  state.lastError = null;
}

module.exports = {
  gate,
  admit,
  askTwice,
  record,
  totals,
  questionsLeft,
  spenders,
  stats,
  cooldownKey,
  cooldownUntil,
  startCooldown,
  cooldownAfterFailure,
  configChanged,
  reset,
  AiLimitError,
  dayOf,
};
