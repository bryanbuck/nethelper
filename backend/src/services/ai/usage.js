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
 *   concurrency   at most `concurrency` calls at once; the rest wait, and
 *                 the switch and budgets are checked again when one's turn
 *                 comes
 *
 * Turning AI off also aborts what is running (`configChanged()`).
 *
 * and `record()` adds what a call spent to the ledger (one row per UTC day
 * and model). Cooldowns (per automation, step and device) keep a flapping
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
  /** code: DISABLED | NOT_CONFIGURED | CHANGED | BUDGET | RATE_CAP | CANCELLED */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const state = {
  calls: [], // start times of calls in the last hour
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

/** Tokens and calls today and this month (UTC), all models together. */
async function totals(now = new Date()) {
  const rows = await getPrisma().aiUsage.findMany({ where: { day: { gte: monthStart(now) } } });
  const today = dayOf(now).getTime();
  const sum = (list) => list.reduce((acc, r) => ({
    calls: acc.calls + r.calls,
    failures: acc.failures + r.failures,
    inputTokens: acc.inputTokens + r.inputTokens,
    outputTokens: acc.outputTokens + r.outputTokens,
    tokens: acc.tokens + r.inputTokens + r.outputTokens,
  }), { calls: 0, failures: 0, inputTokens: 0, outputTokens: 0, tokens: 0 });
  return {
    today: sum(rows.filter((r) => new Date(r.day).getTime() === today)),
    month: sum(rows),
    byModel: Object.values(rows.reduce((acc, r) => {
      const m = acc[r.model] || { model: r.model, calls: 0, tokens: 0 };
      m.calls += r.calls;
      m.tokens += r.inputTokens + r.outputTokens;
      acc[r.model] = m;
      return acc;
    }, {})),
  };
}

function pruneCalls(now = Date.now()) {
  while (state.calls.length && state.calls[0] <= now - HOUR_MS) state.calls.shift();
}

/** Keep the budget alerts in step with what is spent. Returns the periods as [period, budget, used]. */
async function budgetState(config) {
  if (!config.dailyTokenBudget && !config.monthlyTokenBudget) return [];
  const { today, month } = await totals();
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

async function checkBudgets(config) {
  const spent = (await budgetState(config)).find(([, budget, used]) => used >= budget);
  if (spent) throw new AiLimitError('BUDGET', `The AI ${spent[0]} token budget is spent (${spent[2]} of ${spent[1]})`);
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
async function readmit(config) {
  const now = await require('./ai-config.service').current();
  checkSwitch(now);
  // The step already picked its model from the old settings.
  if (['provider', 'baseUrl', 'model', 'fastModel'].some((k) => (now[k] ?? null) !== (config[k] ?? null))) {
    throw new AiLimitError('CHANGED', 'The AI provider or model was changed (Settings → AI) while this waited its turn');
  }
  await checkBudgets(now);
  return now;
}

/**
 * The kill switch, budgets and hourly cap for one model call, which is then
 * counted. `gate()` admits a step's first call; a step that makes more (AI
 * Investigate) admits each further one with the settings as they are now,
 * so turning AI off or a spent budget stops it between calls.
 */
async function admit(config) {
  checkSwitch(config);
  await checkBudgets(config);
  pruneCalls();
  if (state.calls.length >= config.callsPerHour) {
    throw new AiLimitError('RATE_CAP', `The AI call cap is reached (${config.callsPerHour} an hour, Settings → AI)`);
  }
  state.calls.push(Date.now()); // counted from the start, so waiting calls count too
}

/**
 * Run `fn(config)` (one model call, or one step's calls) under the limits:
 * the first call is admitted and the step holds one of the concurrent slots
 * until `fn` returns. Throws AiLimitError
 * when a limit refuses it.
 * @param {Object} config  the provider config in the clear (ai-config.service current())
 * @param {(config) => Promise} fn
 * @param {{ signal?: AbortSignal, abort?: () => void }} options  `signal` is
 *   the step's own; `abort` fires it, when AI is turned off meanwhile
 */
async function gate(config, fn, { signal, abort } = {}) {
  await admit(config);
  const held = { abort, stopped: false };
  state.held.add(held);
  try {
    const waited = await acquire(config.concurrency, signal);
    try {
      return await fn(waited ? await readmit(config) : config);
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

/** Add one call to the ledger and keep the provider alert in step. Never throws. */
async function record({ model, usage, ok, error }) {
  const inputTokens = usage?.inputTokens || 0;
  const outputTokens = usage?.outputTokens || 0;
  try {
    const day = dayOf();
    await getPrisma().aiUsage.upsert({
      where: { day_model: { day, model: model || 'unknown' } },
      create: { day, model: model || 'unknown', calls: 1, failures: ok ? 0 : 1, inputTokens, outputTokens },
      update: {
        calls: { increment: 1 },
        failures: { increment: ok ? 0 : 1 },
        inputTokens: { increment: inputTokens },
        outputTokens: { increment: outputTokens },
      },
    });
    if (inputTokens + outputTokens > 0) {
      const config = await require('./ai-config.service').current();
      if (config) await budgetState(config);
    }
  } catch (err) {
    logger.error('AI usage not recorded', { error: err.message });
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

/** For Settings → AI and System Status. */
async function stats(config) {
  pruneCalls();
  const sums = await totals();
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
  record,
  totals,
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
