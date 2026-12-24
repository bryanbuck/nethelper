/**
 * One interface over the LLM providers automation AI steps call (Settings →
 * AI, ROADMAP item 25): Anthropic's Messages API through the official SDK,
 * and an OpenAI-compatible chat completions endpoint (Ollama, vLLM, ...)
 * over axios. The engine never sees which one answered.
 *
 * complete({ config, model, system, user, schema, maxTokens, signal })
 *   → { data, model, usage: { inputTokens, outputTokens }, stopReason }
 * One call (the AI Analyze step). `config` is the provider config in the
 * clear (ai-config.service current()). `schema` is the JSON schema the answer
 * must follow (structured outputs); the caller still checks the answer, since
 * a local model may not honor it.
 *
 * conversation({ config, model, system, tools }) → a tool-using exchange (the
 * AI Investigate step), see below. The model may only ask for the tools it
 * was given; running them, and deciding when to stop, is the caller's.
 *
 * Failures are LlmError with a code (AUTH, RATE_LIMITED, TIMEOUT,
 * UNAVAILABLE, BAD_REQUEST, REFUSED, TRUNCATED, BAD_ANSWER, SCHEMA, CANCELLED)
 * and a message fit for run history: never the key, never the prompt. SCHEMA
 * is Claude giving up on the answer's format: asking again can work, so the
 * callers do, once, as a further call under the limits.
 */

const axios = require('axios');
const { ANTHROPIC_MODELS } = require('../../constants/ai');

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const MAX_ERROR_CHARS = 300;
// Tries of a call the provider answered with an error (nothing was billed),
// the waits between them, and the longest `retry-after` worth waiting for.
const RETRY_WAITS_MS = [500, 2000];
const MAX_RETRY_AFTER_MS = 10000;
const TRUNCATED_MESSAGE = 'The answer was cut off at the output token limit (Settings → AI)';

class LlmError extends Error {
  constructor(code, message, { status, usage } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    // Tokens a failed call still spent: as reported (a refusal, a cut-off
    // answer), or `estimated` for one that was given up on.
    this.usage = usage || null;
  }
}

const clip = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_CHARS);

/**
 * What a call given up on (timed out or stopped) probably cost. The provider
 * never reported it but goes on to bill what it read and wrote, so the
 * budgets count about 3 characters a token in, and out what a fast model
 * writes in the time, up to the call's limit. Meant to err high.
 */
function estimateUsage(body, startedAt) {
  const chars = JSON.stringify([body.system, body.messages, body.tools]).length;
  return {
    inputTokens: Math.ceil(chars / 3),
    outputTokens: Math.min(body.max_tokens || 0, Math.ceil((Date.now() - startedAt) / 10)),
    estimated: true,
  };
}

const wait = (ms, signal) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener?.('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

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
  // maxRetries 0: the SDK would also repeat a call that timed out, which may
  // have been billed already. anthropicSend() retries what is safe to.
  return new AnthropicSdk({ apiKey: config.apiKey, timeout: timeoutMs, maxRetries: 0 });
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

/** How long to wait before trying again after `error`, or null not to. */
function retryWait(error, attempt) {
  const status = error?.status;
  if (attempt >= RETRY_WAITS_MS.length || !(status === 409 || status === 429 || status >= 500)) return null;
  const after = Number(error.headers?.get?.('retry-after')) * 1000;
  if (after > MAX_RETRY_AFTER_MS) return null;
  return Math.max(after || 0, RETRY_WAITS_MS[attempt]);
}

/** Send, retrying a busy or failing API; every try together stays within the timeout. */
async function anthropicSend(send, request, { signal, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) throw new LlmError('CANCELLED', 'The run was cancelled');
    const startedAt = Date.now();
    try {
      return await send({ signal, timeout: Math.max(1, deadline - startedAt) });
    } catch (error) {
      const ms = retryWait(error, attempt);
      if (ms === null || Date.now() + ms >= deadline) {
        const known = anthropicError(error);
        if (known.code === 'TIMEOUT' || known.code === 'CANCELLED') known.usage = estimateUsage(request, startedAt);
        throw known;
      }
      await wait(ms, signal);
    }
  }
}

/**
 * One Messages API call. Adds effort and refusal fallbacks where the model
 * takes them; a refusal and a cut-off answer throw (with the tokens spent).
 */
async function anthropicCall(config, body, { signal, timeoutMs, outputConfig = {} }) {
  if (!config.apiKey) throw new LlmError('AUTH', 'No Anthropic API key is set');
  const known = ANTHROPIC_MODELS.find((m) => m.id === body.model);
  const effort = known?.effort && config.effort ? { effort: config.effort } : {};
  const output = { ...outputConfig, ...effort };
  const request = { ...body, ...(Object.keys(output).length ? { output_config: output } : {}) };
  const client = anthropicClient(config, timeoutMs);
  // A safety decline is retried on the model Anthropic picks for that
  // category, inside the same call, where the model offers it.
  const response = await anthropicSend((options) => (known?.fallbacks
    ? client.beta.messages.create({ ...request, betas: [FALLBACK_BETA], fallbacks: 'default' }, options)
    : client.messages.create(request, options)), request, { signal, timeoutMs });
  const u = response.usage || {};
  const usage = {
    inputTokens: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0),
    outputTokens: u.output_tokens || 0,
  };
  if (response.stop_reason === 'refusal') {
    const category = response.stop_details?.category;
    throw new LlmError('REFUSED', `The model declined to answer${category ? ` (${category})` : ''}`, { usage });
  }
  if (response.stop_reason === 'max_tokens') throw new LlmError('TRUNCATED', TRUNCATED_MESSAGE, { usage });
  // Its content is unusable: empty, cut short, or a tool call not to be run.
  if (response.stop_reason === 'schema_enforcement_failed') throw new LlmError('SCHEMA', 'The model could not put its answer in the requested format', { usage });
  return { response, usage, model: response.model || body.model };
}

const anthropicText = (response) => (response.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');

async function completeAnthropic({ config, model, system, user, schema, maxTokens, signal, timeoutMs }) {
  const { response, usage, model: answered } = await anthropicCall(config, {
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
  }, { signal, timeoutMs, outputConfig: { format: { type: 'json_schema', schema } } });
  return { data: parseAnswer(anthropicText(response), usage), model: answered, usage, stopReason: response.stop_reason };
}

// --------------------------------------------------- OpenAI-compatible (local)

function chatUrl(baseUrl) {
  return `${String(baseUrl || '').replace(/\/+$/, '')}/chat/completions`;
}

/** One /chat/completions call; returns { choice, usage, model }. */
async function openAiCall(config, body, { signal, timeoutMs }) {
  if (!config.baseUrl) throw new LlmError('BAD_REQUEST', 'No endpoint URL is set');
  if (signal?.aborted) throw new LlmError('CANCELLED', 'The run was cancelled');
  const startedAt = Date.now();
  let response;
  try {
    response = await axios.post(chatUrl(config.baseUrl), { ...body, stream: false }, {
      headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
      timeout: timeoutMs,
      signal,
      maxRedirects: 0,
      validateStatus: () => true,
    });
  } catch (error) {
    const spent = () => ({ usage: estimateUsage(body, startedAt) });
    if (axios.isCancel(error)) throw new LlmError('CANCELLED', 'The run was cancelled', spent());
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') throw new LlmError('TIMEOUT', 'The model did not answer in time', spent());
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
  if (choice?.finish_reason === 'length') throw new LlmError('TRUNCATED', TRUNCATED_MESSAGE, { usage });
  if (choice?.message?.refusal) throw new LlmError('REFUSED', 'The model declined to answer', { usage });
  return { choice, usage, model: data?.model || body.model };
}

const jsonFormat = (schema) => ({ type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } });

async function completeOpenAi({ config, model, system, user, schema, maxTokens, signal, timeoutMs }) {
  const { choice, usage, model: answered } = await openAiCall(config, {
    model,
    max_tokens: maxTokens,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    response_format: jsonFormat(schema),
  }, { signal, timeoutMs });
  return { data: parseAnswer(choice?.message?.content, usage), model: answered, usage, stopReason: choice?.finish_reason || null };
}

// ------------------------------------------------------------ conversations

/**
 * A tool-using exchange. Usage:
 *
 *   const convo = conversation({ config, model, system, tools })
 *   convo.say(text)                         the first user message
 *   const turn = await convo.next(options)  → { calls, text, usage, model }
 *     calls: [{ id, name, input }] the tools the model asks for (input null
 *     when its arguments were not JSON); none means it is done
 *   convo.answer([{ id, content, isError }]) one result per call, in order
 *   const final = await convo.finish({ schema, instruction, ...options })
 *     → { data, usage, model } the closing answer in the schema, with tools
 *     still defined (the history holds tool calls) but no call allowed.
 *     After a SCHEMA failure it can be called again: the instruction, already
 *     in the history, isn't repeated
 *
 * options: { signal, timeoutMs }. tools: [{ name, description, inputSchema }].
 * The provider's own message shapes are kept as returned (thinking blocks
 * included), so the history is only ever appended to.
 */

function anthropicConversation({ config, model, system, tools, maxTokens }) {
  const messages = [];
  const toolDefs = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
  const base = (toolChoice) => ({
    model,
    max_tokens: maxTokens,
    system,
    messages,
    tools: toolDefs,
    tool_choice: { type: toolChoice },
    // Each turn re-sends the whole exchange: cache its prefix.
    cache_control: { type: 'ephemeral' },
  });
  const sayText = (text) => {
    const last = messages[messages.length - 1];
    if (last?.role === 'user') {
      if (typeof last.content === 'string') last.content = [{ type: 'text', text: last.content }];
      last.content.push({ type: 'text', text });
    } else messages.push({ role: 'user', content: text });
  };
  let closing = false;
  return {
    say: sayText,
    async next({ signal, timeoutMs } = {}) {
      // tool_choice auto: forcing a tool is refused by current Claude models.
      const { response, usage, model: answered } = await anthropicCall(config, base('auto'), { signal, timeoutMs });
      const requested = (response.content || []).filter((b) => b.type === 'tool_use');
      // Only a turn that stopped to use tools holds complete calls.
      if (requested.length && response.stop_reason !== 'tool_use') {
        throw new LlmError('BAD_ANSWER', `The model stopped in the middle of a tool call (${clip(response.stop_reason)})`, { usage });
      }
      messages.push({ role: 'assistant', content: response.content });
      const calls = requested
        .map((b) => ({ id: b.id, name: b.name, input: b.input && typeof b.input === 'object' ? b.input : null }));
      return { calls, text: anthropicText(response), usage, model: answered };
    },
    answer(results) {
      messages.push({
        role: 'user',
        content: results.map((r) => ({
          type: 'tool_result', tool_use_id: r.id, content: r.content, ...(r.isError ? { is_error: true } : {}),
        })),
      });
    },
    async finish({ schema, instruction, signal, timeoutMs } = {}) {
      if (!closing) sayText(instruction);
      closing = true;
      const { response, usage, model: answered } = await anthropicCall(config, base('none'), {
        signal, timeoutMs, outputConfig: { format: { type: 'json_schema', schema } },
      });
      messages.push({ role: 'assistant', content: response.content });
      return { data: parseAnswer(anthropicText(response), usage), usage, model: answered };
    },
    messages,
  };
}

function parseArguments(text) {
  if (text && typeof text === 'object') return text;
  try {
    const value = JSON.parse(text || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function openAiConversation({ config, model, system, tools, maxTokens }) {
  const messages = [{ role: 'system', content: system }];
  const toolDefs = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
  const base = (toolChoice) => ({ model, max_tokens: maxTokens, messages, tools: toolDefs, tool_choice: toolChoice });
  return {
    say(text) {
      messages.push({ role: 'user', content: text });
    },
    async next({ signal, timeoutMs } = {}) {
      const { choice, usage, model: answered } = await openAiCall(config, base('auto'), { signal, timeoutMs });
      const message = choice?.message || {};
      const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      messages.push({ role: 'assistant', content: message.content ?? null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) });
      const calls = toolCalls.map((c) => ({ id: c.id, name: c.function?.name, input: parseArguments(c.function?.arguments) }));
      return { calls, text: message.content || '', usage, model: answered };
    },
    answer(results) {
      for (const r of results) {
        messages.push({ role: 'tool', tool_call_id: r.id, content: r.isError ? `Error: ${r.content}` : r.content });
      }
    },
    async finish({ schema, instruction, signal, timeoutMs } = {}) {
      messages.push({ role: 'user', content: instruction });
      const { choice, usage, model: answered } = await openAiCall(config, { ...base('none'), response_format: jsonFormat(schema) }, { signal, timeoutMs });
      messages.push({ role: 'assistant', content: choice?.message?.content ?? null });
      return { data: parseAnswer(choice?.message?.content, usage), usage, model: answered };
    },
    messages,
  };
}

// ------------------------------------------------------------------ public

const PROVIDERS = {
  anthropic: { complete: completeAnthropic, conversation: anthropicConversation },
  'openai-compatible': { complete: completeOpenAi, conversation: openAiConversation },
};

function providerOf(config) {
  const provider = PROVIDERS[config?.provider];
  if (!provider) throw new LlmError('BAD_REQUEST', `Unknown provider ${config?.provider}`);
  return provider;
}

/**
 * One call. `timeoutMs` bounds each attempt; `signal` aborts it (a cancelled
 * run).
 */
async function complete({ config, model, system, user, schema, maxTokens, signal, timeoutMs }) {
  return providerOf(config).complete({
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

/** A tool-using exchange (see above). Each call's timeout defaults to the provider's. */
function conversation({ config, model, system, tools, maxTokens }) {
  const convo = providerOf(config).conversation({
    config, model: model || config.model, system, tools, maxTokens: maxTokens || config.maxOutputTokens,
  });
  const withTimeout = (fn) => (options = {}) => fn({ ...options, timeoutMs: options.timeoutMs || config.timeoutSeconds * 1000 });
  return { ...convo, next: withTimeout(convo.next), finish: withTimeout(convo.finish) };
}

module.exports = { complete, conversation, LlmError, parseAnswer, chatUrl, FALLBACK_BETA };
