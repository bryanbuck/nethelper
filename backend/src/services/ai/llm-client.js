/**
 * One interface over the LLM providers automation AI steps call (Settings →
 * AI, ROADMAP item 25): Anthropic's Messages API through the official SDK,
 * and an OpenAI-compatible chat completions endpoint (Ollama, vLLM, ...)
 * over axios. The engine never sees which one answered.
 *
 * complete({ config, model, system, user, schema, maxTokens, signal })
 *   → { data, model, usage: { inputTokens, outputTokens }, stopReason }
 * `config` is the provider config in the clear (ai-config.service current()).
 * `schema` is the JSON schema the answer must follow (structured outputs);
 * the caller still checks the answer, since a local model may not honor it.
 *
 * Failures are LlmError with a code (AUTH, RATE_LIMITED, TIMEOUT,
 * UNAVAILABLE, BAD_REQUEST, REFUSED, TRUNCATED, BAD_ANSWER, CANCELLED) and a
 * message fit for run history: never the key, never the prompt.
 */

const axios = require('axios');
const { ANTHROPIC_MODELS } = require('../../constants/ai');

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const MAX_ERROR_CHARS = 300;

class LlmError extends Error {
  constructor(code, message, { status, usage } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    // Tokens a failed call still spent (a refusal or a cut-off answer).
    this.usage = usage || null;
  }
}

const clip = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_CHARS);

/** The answer text as JSON; tolerates a ```json fence around it (local models add one). */
function parseAnswer(text, usage) {
  const body = String(text || '').trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  try {
    const data = JSON.parse(body);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {
    // reported below
  }
  throw new LlmError('BAD_ANSWER', 'The model did not answer in the requested format', { usage });
}

// ---------------------------------------------------------------- Anthropic

let AnthropicSdk;
function anthropicClient(config, timeoutMs) {
  if (!AnthropicSdk) {
    const sdk = require('@anthropic-ai/sdk');
    AnthropicSdk = sdk.default || sdk;
  }
  // maxRetries: the SDK retries 408/409/429/5xx and connection errors with backoff.
  return new AnthropicSdk({ apiKey: config.apiKey, timeout: timeoutMs, maxRetries: 2 });
}

function anthropicError(error) {
  const sdk = AnthropicSdk || {};
  if (sdk.APIUserAbortError && error instanceof sdk.APIUserAbortError) return new LlmError('CANCELLED', 'The run was cancelled');
  if (sdk.APIConnectionTimeoutError && error instanceof sdk.APIConnectionTimeoutError) return new LlmError('TIMEOUT', 'The model did not answer in time');
  if (sdk.APIConnectionError && error instanceof sdk.APIConnectionError) return new LlmError('UNAVAILABLE', 'Could not reach the Anthropic API');
  const status = error?.status;
  if (status === 401 || status === 403) return new LlmError('AUTH', 'Anthropic refused the API key', { status });
  if (status === 429) return new LlmError('RATE_LIMITED', 'Anthropic rate limit reached; try again later', { status });
  if (status >= 500 || status === 529) return new LlmError('UNAVAILABLE', `Anthropic answered HTTP ${status}`, { status });
  if (status) return new LlmError('BAD_REQUEST', `Anthropic refused the request: ${clip(error.error?.error?.message || error.message)}`, { status });
  return new LlmError('UNAVAILABLE', `The Anthropic call failed: ${clip(error?.message)}`);
}

async function completeAnthropic({ config, model, system, user, schema, maxTokens, signal, timeoutMs }) {
  if (!config.apiKey) throw new LlmError('AUTH', 'No Anthropic API key is set');
  const known = ANTHROPIC_MODELS.find((m) => m.id === model);
  const body = {
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
    output_config: {
      format: { type: 'json_schema', schema },
      ...(known?.effort && config.effort ? { effort: config.effort } : {}),
    },
  };
  const client = anthropicClient(config, timeoutMs);
  let response;
  try {
    // A safety decline is retried on the model Anthropic picks for that
    // category, inside the same call, where the model offers it.
    response = known?.fallbacks
      ? await client.beta.messages.create({ ...body, betas: [FALLBACK_BETA], fallbacks: 'default' }, { signal })
      : await client.messages.create(body, { signal });
  } catch (error) {
    throw anthropicError(error);
  }
  const u = response.usage || {};
  const usage = {
    inputTokens: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0),
    outputTokens: u.output_tokens || 0,
  };
  if (response.stop_reason === 'refusal') {
    const category = response.stop_details?.category;
    throw new LlmError('REFUSED', `The model declined to answer${category ? ` (${category})` : ''}`, { usage });
  }
  if (response.stop_reason === 'max_tokens') {
    throw new LlmError('TRUNCATED', 'The answer was cut off at the output token limit (Settings → AI)', { usage });
  }
  const text = (response.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  return { data: parseAnswer(text, usage), model: response.model || model, usage, stopReason: response.stop_reason };
}

// --------------------------------------------------- OpenAI-compatible (local)

function chatUrl(baseUrl) {
  return `${String(baseUrl || '').replace(/\/+$/, '')}/chat/completions`;
}

async function completeOpenAi({ config, model, system, user, schema, maxTokens, signal, timeoutMs }) {
  if (!config.baseUrl) throw new LlmError('BAD_REQUEST', 'No endpoint URL is set');
  let response;
  try {
    response = await axios.post(chatUrl(config.baseUrl), {
      model,
      max_tokens: maxTokens,
      stream: false,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } },
    }, {
      headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
      timeout: timeoutMs,
      signal,
      maxRedirects: 0,
      validateStatus: () => true,
    });
  } catch (error) {
    if (axios.isCancel(error)) throw new LlmError('CANCELLED', 'The run was cancelled');
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') throw new LlmError('TIMEOUT', 'The model did not answer in time');
    throw new LlmError('UNAVAILABLE', `Could not reach the model endpoint (${error.code || 'connection failed'})`);
  }
  const { status, data } = response;
  const apiMessage = () => clip(data?.error?.message || data?.error || data?.message || (typeof data === 'string' ? data : ''));
  if (status === 401 || status === 403) throw new LlmError('AUTH', 'The model endpoint refused the API key', { status });
  if (status === 429) throw new LlmError('RATE_LIMITED', 'The model endpoint is rate limiting; try again later', { status });
  if (status >= 500) throw new LlmError('UNAVAILABLE', `The model endpoint answered HTTP ${status}${apiMessage() ? `: ${apiMessage()}` : ''}`, { status });
  if (status < 200 || status >= 300) throw new LlmError('BAD_REQUEST', `The model endpoint refused the request (HTTP ${status})${apiMessage() ? `: ${apiMessage()}` : ''}`, { status });

  const usage = { inputTokens: data?.usage?.prompt_tokens || 0, outputTokens: data?.usage?.completion_tokens || 0 };
  const choice = data?.choices?.[0];
  if (choice?.finish_reason === 'length') {
    throw new LlmError('TRUNCATED', 'The answer was cut off at the output token limit (Settings → AI)', { usage });
  }
  if (choice?.message?.refusal) throw new LlmError('REFUSED', 'The model declined to answer', { usage });
  return { data: parseAnswer(choice?.message?.content, usage), model: data?.model || model, usage, stopReason: choice?.finish_reason || null };
}

// ------------------------------------------------------------------ public

const PROVIDERS = {
  anthropic: completeAnthropic,
  'openai-compatible': completeOpenAi,
};

/**
 * One call. `timeoutMs` bounds each attempt; `signal` aborts it (a cancelled
 * run).
 */
async function complete({ config, model, system, user, schema, maxTokens, signal, timeoutMs }) {
  const provider = PROVIDERS[config?.provider];
  if (!provider) throw new LlmError('BAD_REQUEST', `Unknown provider ${config?.provider}`);
  return provider({
    config,
    model: model || config.model,
    system,
    user,
    schema,
    maxTokens: maxTokens || config.maxOutputTokens,
    signal,
    timeoutMs: timeoutMs || config.timeoutSeconds * 1000,
  });
}

module.exports = { complete, LlmError, parseAnswer, chatUrl, FALLBACK_BETA };
