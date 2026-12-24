/**
 * Settings → AI (admin only): the LLM provider automation AI steps call
 * (ROADMAP item 25). One `AiConfig` row, cached in memory and dropped on
 * every write. `enabled` is the kill switch: off, no step calls a model.
 *
 * The API key is field-encrypted and returned as '***'. A blank or '***' key
 * on save keeps the stored one only while it goes to the same place: the same
 * provider and, for an OpenAI-compatible endpoint, the same destination
 * (utils/url-destination.js). Anywhere new needs the key typed again.
 *
 * What the model may read is limited like an API token's: data classes and an
 * optional device-group scope. Steps read through the tool registry with
 * this access (services/ai/analyze.js).
 */

const { getPrisma } = require('../../config/database');
const encryption = require('../../utils/encryption');
const { sameDestination } = require('../../utils/url-destination');
const {
  AI_DATA_CLASSES, AI_PROVIDERS, ANTHROPIC_MODELS, AI_EFFORTS, AI_DEFAULTS, AI_LIMITS, AI_ASK_ROLES,
} = require('../../constants/ai');

const SECRET_MASK = '***';
const MODEL_RE = /^[A-Za-z0-9][\w.:/@-]{0,119}$/;
const MAX_URL_LENGTH = 500;
const MAX_KEY_LENGTH = 1024;
const MAX_SCOPE_GROUPS = 50;

const httpError = (status, message) => Object.assign(new Error(message), { statusCode: status });

function intField(fields, name, { optional = false } = {}) {
  const raw = fields[name];
  // Not sent: the default. An optional one sent as null or blank: no limit.
  if (raw === undefined) return AI_DEFAULTS[name] ?? null;
  if (raw === '' || raw === null) return optional ? null : AI_DEFAULTS[name];
  const value = Number(raw);
  const [min, max] = AI_LIMITS[name];
  if (!Number.isInteger(value) || value < min || value > max) {
    throw httpError(400, `${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function modelField(value, name, { optional = false } = {}) {
  const text = String(value ?? '').trim();
  if (!text) {
    if (optional) return null;
    throw httpError(400, `${name} is required`);
  }
  if (!MODEL_RE.test(text)) throw httpError(400, `"${text.slice(0, 60)}" is not a model name`);
  return text;
}

function baseUrlField(value) {
  const text = String(value ?? '').trim().replace(/\/+$/, '');
  if (!text) throw httpError(400, 'The endpoint URL is required, e.g. http://ollama:11434/v1');
  if (text.length > MAX_URL_LENGTH) throw httpError(400, 'The endpoint URL is too long');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw httpError(400, `"${text.slice(0, 80)}" is not a URL`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw httpError(400, 'The endpoint URL must start with http:// or https://');
  if (url.username || url.password) throw httpError(400, 'Put the key in the API key field, not in the URL');
  return text;
}

function classesField(value) {
  if (value === undefined) return AI_DEFAULTS.dataClasses;
  if (!Array.isArray(value)) throw httpError(400, 'dataClasses must be a list');
  const unknown = value.filter((c) => !AI_DATA_CLASSES.includes(c));
  if (unknown.length) throw httpError(400, `Unknown data class: ${unknown.join(', ')}`);
  const classes = AI_DATA_CLASSES.filter((c) => value.includes(c));
  if (!classes.length) throw httpError(400, 'Pick at least one data class');
  return classes;
}

function askRoleField(value) {
  if (value === undefined || value === null || value === '') return AI_DEFAULTS.askMinRole;
  if (!AI_ASK_ROLES.includes(value)) throw httpError(400, `askMinRole must be one of ${AI_ASK_ROLES.join(', ')}`);
  return value;
}

async function scopeField(value) {
  if (value === undefined || value === null) return null;
  const groupIds = value?.groupIds;
  if (!Array.isArray(groupIds) || !groupIds.length || groupIds.some((id) => typeof id !== 'string')) {
    throw httpError(400, 'deviceScope is null (every device) or { groupIds: [...] }');
  }
  const unique = [...new Set(groupIds)];
  if (unique.length > MAX_SCOPE_GROUPS) throw httpError(400, `At most ${MAX_SCOPE_GROUPS} groups`);
  const found = await getPrisma().deviceGroup.findMany({ where: { id: { in: unique } }, select: { id: true } });
  if (found.length !== unique.length) throw httpError(400, 'A device group in the scope does not exist');
  return { groupIds: unique };
}

/** Where a stored key was meant to go: it may be reused only for the same place. */
function sameKeyDestination(stored, next) {
  if (!stored || stored.provider !== next.provider) return false;
  if (next.provider === 'anthropic') return true;
  return sameDestination(stored.baseUrl, next.baseUrl);
}

class AiConfigService {
  constructor() {
    this.row = undefined; // undefined = not read yet; null = no row
  }

  invalidate() {
    this.row = undefined;
  }

  async getRow() {
    if (this.row === undefined) {
      this.row = await getPrisma().aiConfig.findFirst({ orderBy: { createdAt: 'asc' } });
    }
    return this.row;
  }

  /** The row as a config with the key in the clear, or null. */
  rowConfig(row) {
    if (!row) return null;
    return {
      enabled: row.enabled,
      provider: row.provider,
      baseUrl: row.baseUrl || null,
      apiKey: row.apiKey ? encryption.decrypt(row.apiKey) : null,
      model: row.model,
      fastModel: row.fastModel || null,
      effort: row.effort,
      maxOutputTokens: row.maxOutputTokens,
      maxContextChars: row.maxContextChars,
      timeoutSeconds: row.timeoutSeconds,
      concurrency: row.concurrency,
      callsPerHour: row.callsPerHour,
      dailyTokenBudget: row.dailyTokenBudget ?? null,
      monthlyTokenBudget: row.monthlyTokenBudget ?? null,
      askQuestionsPerDay: row.askQuestionsPerDay ?? null,
      automationRunsPerDay: row.automationRunsPerDay ?? null,
      automationShare: row.automationShare ?? AI_DEFAULTS.automationShare,
      dataClasses: (row.dataClasses || []).filter((c) => AI_DATA_CLASSES.includes(c)),
      deviceScope: row.deviceScope?.groupIds ? { groupIds: row.deviceScope.groupIds } : null,
      askMinRole: row.askMinRole || AI_DEFAULTS.askMinRole,
      pseudonymize: row.pseudonymize ?? AI_DEFAULTS.pseudonymize,
      updatedAt: row.updatedAt,
    };
  }

  /** The provider config (key in the clear), or null when none is saved. */
  async current() {
    return this.rowConfig(await this.getRow());
  }

  /** The settings card: values with the key masked, plus the choices. */
  async get() {
    const config = await this.current();
    return {
      config: config && { ...config, apiKey: config.apiKey ? SECRET_MASK : null },
      defaults: AI_DEFAULTS,
      limits: AI_LIMITS,
      models: ANTHROPIC_MODELS,
    };
  }

  /** A validated config from the card's fields; the key from `stored` when left blank or masked. */
  async fromFields(fields = {}, stored = null) {
    const provider = fields.provider || AI_DEFAULTS.provider;
    if (!AI_PROVIDERS.includes(provider)) throw httpError(400, `provider must be one of ${AI_PROVIDERS.join(', ')}`);
    const baseUrl = provider === 'openai-compatible' ? baseUrlField(fields.baseUrl) : null;
    const typed = typeof fields.apiKey === 'string' ? fields.apiKey.trim() : '';
    const keep = typed === '' || typed === SECRET_MASK;
    if (typed.length > MAX_KEY_LENGTH) throw httpError(400, 'The API key is too long');
    let apiKey = typed;
    if (keep) {
      if (stored?.apiKey && !sameKeyDestination(stored, { provider, baseUrl })) {
        if (typed === SECRET_MASK) throw httpError(400, 'The provider or endpoint changed, so enter its API key again');
        apiKey = null;
      } else {
        apiKey = stored?.apiKey || null;
      }
    }
    const enabled = fields.enabled === true;
    if (enabled && provider === 'anthropic' && !apiKey) throw httpError(400, 'Enter an Anthropic API key before turning AI steps on');
    const effort = fields.effort || AI_DEFAULTS.effort;
    if (!AI_EFFORTS.includes(effort)) throw httpError(400, `effort must be one of ${AI_EFFORTS.join(', ')}`);
    const dailyTokenBudget = intField(fields, 'dailyTokenBudget', { optional: true });
    const monthlyTokenBudget = intField(fields, 'monthlyTokenBudget', { optional: true });
    if (dailyTokenBudget && monthlyTokenBudget && dailyTokenBudget > monthlyTokenBudget) {
      throw httpError(400, 'The daily budget is larger than the monthly one');
    }
    return {
      enabled,
      provider,
      baseUrl,
      apiKey: apiKey || null,
      model: modelField(fields.model ?? (provider === 'anthropic' ? AI_DEFAULTS.model : ''), 'model'),
      fastModel: modelField(fields.fastModel, 'fastModel', { optional: true }),
      effort,
      maxOutputTokens: intField(fields, 'maxOutputTokens'),
      maxContextChars: intField(fields, 'maxContextChars'),
      timeoutSeconds: intField(fields, 'timeoutSeconds'),
      concurrency: intField(fields, 'concurrency'),
      callsPerHour: intField(fields, 'callsPerHour'),
      dailyTokenBudget,
      monthlyTokenBudget,
      askQuestionsPerDay: intField(fields, 'askQuestionsPerDay', { optional: true }),
      automationRunsPerDay: intField(fields, 'automationRunsPerDay', { optional: true }),
      automationShare: intField(fields, 'automationShare'),
      dataClasses: classesField(fields.dataClasses),
      deviceScope: await scopeField(fields.deviceScope),
      askMinRole: askRoleField(fields.askMinRole),
      pseudonymize: fields.pseudonymize === undefined ? AI_DEFAULTS.pseudonymize : fields.pseudonymize === true,
    };
  }

  async save(fields, userId) {
    const row = await this.getRow();
    const config = await this.fromFields(fields, this.rowConfig(row));
    const data = {
      ...config,
      apiKey: config.apiKey ? encryption.encrypt(config.apiKey) : null,
      deviceScope: config.deviceScope ?? null,
      updatedById: userId || null,
    };
    if (data.deviceScope === null) {
      const { Prisma } = require('@prisma/client');
      data.deviceScope = Prisma.DbNull;
    }
    const prisma = getPrisma();
    if (row) await prisma.aiConfig.update({ where: { id: row.id }, data });
    else await prisma.aiConfig.create({ data });
    this.invalidate();
    require('./usage').configChanged({ enabled: config.enabled });
    return this.get();
  }

  async remove() {
    await getPrisma().aiConfig.deleteMany({});
    this.invalidate();
    require('./usage').configChanged({ enabled: false });
    return this.get();
  }

  /**
   * One small call to check the card's settings (unsaved fields when given,
   * with the stored key behind a masked one). Counts toward usage like any
   * call, but ignores the kill switch and the budgets: it is how an admin
   * checks the key before turning steps on.
   */
  async test(fields, userId) {
    const stored = await this.current();
    const config = fields && Object.keys(fields).length ? await this.fromFields(fields, stored) : stored;
    if (!config) throw httpError(400, 'Nothing to test: save the provider first or send its settings');
    const { complete } = require('./llm-client');
    const usage = require('./usage');
    const started = Date.now();
    const who = { source: 'test', id: userId };
    try {
      const answer = await complete({
        config,
        system: 'You check that an API connection works.',
        user: 'Reply with {"ok": true}.',
        schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
        maxTokens: 4096, // thinking counts, and the card may ask for a high effort
        timeoutMs: Math.min(config.timeoutSeconds, 60) * 1000,
      });
      await usage.record({ model: answer.model, usage: answer.usage, ok: true, who });
      return { ok: answer.data.ok === true, model: answer.model, ms: Date.now() - started, usage: answer.usage };
    } catch (error) {
      if (error.usage) await usage.record({ model: config.model, usage: error.usage, ok: false, who });
      return { ok: false, error: error.code ? error.message : 'The call failed', code: error.code || 'FAILED', ms: Date.now() - started };
    }
  }
}

module.exports = new AiConfigService();
module.exports.SECRET_MASK = SECRET_MASK;
module.exports.sameKeyDestination = sameKeyDestination;
