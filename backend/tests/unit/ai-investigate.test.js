/**
 * The AI Investigate step (ROADMAP item 25 phase 3): the tool-using
 * conversation in services/ai/llm-client.js for both providers, and the
 * bounded loop in services/ai/investigate.js run through the engine.
 *
 * No network: the Anthropic SDK and axios are mocked, and tool calls are
 * stubbed (the registry's own checks have their tests in ai-tools).
 */

const mockCreate = jest.fn();
const mockBetaCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => {
  class APIError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }
  class APIConnectionError extends Error {}
  class APIConnectionTimeoutError extends APIConnectionError {}
  class APIUserAbortError extends Error {}
  class Anthropic {
    constructor(options) {
      this.options = options;
      this.messages = { create: mockCreate };
      this.beta = { messages: { create: mockBetaCreate } };
    }
  }
  Object.assign(Anthropic, { APIError, APIConnectionError, APIConnectionTimeoutError, APIUserAbortError });
  return { __esModule: true, default: Anthropic };
});

const mockAxiosPost = jest.fn();
jest.mock('axios', () => {
  const actual = jest.requireActual('axios');
  return { ...actual, post: (...args) => mockAxiosPost(...args), isCancel: actual.isCancel };
});

const mockAlerts = {
  raise: jest.fn(async (rule, payload) => ({ id: 'al1', occurrences: 1, rule, ...payload })),
  clear: jest.fn(async () => null),
  acknowledge: jest.fn(async () => []),
};
jest.mock('../../src/services/alert.service', () => mockAlerts);

const mockAudit = { record: jest.fn(async () => {}) };
jest.mock('../../src/services/audit.service', () => mockAudit);

const mockPrisma = {
  aiUsage: { upsert: jest.fn(async () => ({})), findMany: jest.fn(async () => []) },
  automation: { findUnique: jest.fn(async () => ({ userId: 'u1', createdBy: { id: 'u1', role: 'admin' } })) },
  aiConfig: { findFirst: jest.fn(async () => null) },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const FAKE_TOOLS = [
  { name: 'get_device', description: 'One device', dataClass: 'inventory', inputSchema: { type: 'object', properties: { device: { type: 'string' } }, required: ['device'] } },
  { name: 'device_history', description: 'History', dataClass: 'inventory', inputSchema: { type: 'object', properties: { device: { type: 'string' } } } },
  { name: 'device_neighbors', description: 'Neighbors', dataClass: 'network', inputSchema: { type: 'object', properties: { device: { type: 'string' } } } },
  { name: 'where_is', description: 'Where is', dataClass: 'identity', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
];
const mockCallTool = jest.fn();
const mockVisibleTools = jest.fn((access) => FAKE_TOOLS.filter((t) => access.dataClasses.includes(t.dataClass)));
jest.mock('../../src/services/ai/tools', () => {
  const actual = jest.requireActual('../../src/services/ai/tools/registry');
  return { ...actual, callTool: (...args) => mockCallTool(...args), visibleTools: (...args) => mockVisibleTools(...args) };
});

const { conversation } = require('../../src/services/ai/llm-client');
const usage = require('../../src/services/ai/usage');
const investigate = require('../../src/services/ai/investigate');
const aiConfig = require('../../src/services/ai/ai-config.service');
const { run, validate } = require('../../src/services/automation/engine');
const { ToolError } = require('../../src/services/ai/tools/registry');
const { AI_INVESTIGATION } = require('../../src/constants/ai');

const providerConfig = (extra = {}) => ({
  enabled: true,
  provider: 'anthropic',
  apiKey: 'sk-test',
  baseUrl: null,
  model: 'claude-opus-5-5',
  fastModel: 'claude-haiku-5-5',
  effort: 'medium',
  maxOutputTokens: 4000,
  maxContextChars: 20000,
  timeoutSeconds: 30,
  concurrency: 1,
  callsPerHour: 100,
  dailyTokenBudget: null,
  monthlyTokenBudget: null,
  dataClasses: ['inventory', 'network'],
  deviceScope: null,
  ...extra,
});

const usageOf = (input = 1000, output = 100) => ({ input_tokens: input, output_tokens: output });
const toolTurn = (calls, extra = {}) => ({
  model: 'claude-opus-5-5',
  stop_reason: 'tool_use',
  content: [
    { type: 'thinking', thinking: '', signature: 'sig' },
    ...calls.map(([id, name, input]) => ({ type: 'tool_use', id, name, input })),
  ],
  usage: usageOf(),
  ...extra,
});
const doneTurn = (text = 'Done.') => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: usageOf() });
const finalTurn = (data) => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(data) }], usage: usageOf(2000, 400) });

const VERDICT = {
  report: 'I read sw1 and its history. Its uplink went down at 10:02, two minutes before the alert.',
  summary: 'sw1 lost its uplink to core1 at 10:02.',
  severity: 'critical',
  label: 'upstream',
  findings: ['1/1/49 down 10:02'],
  confidence: 'high',
};

// The SDK is handed the live messages array, which the conversation keeps
// appending to: snapshot each request as it was sent.
const sent = [];
const snapshot = (body) => sent.push(JSON.parse(JSON.stringify(body)));

beforeEach(() => {
  jest.clearAllMocks();
  usage.reset();
  aiConfig.invalidate();
  sent.length = 0;
});

describe('llm-client conversation: Anthropic', () => {
  const tools = [FAKE_TOOLS[0]];

  test('tool rounds with tool_choice auto, thinking passed back, results then the closing call in the schema', async () => {
    mockBetaCreate.mockImplementation(async (body) => {
      snapshot(body);
      return sent.length === 1 ? toolTurn([['tu1', 'get_device', { device: 'sw1' }]]) : finalTurn({ ok: true });
    });
    const convo = conversation({ config: providerConfig(), system: 'sys', tools });
    convo.say('brief');
    const turn = await convo.next();
    expect(turn.calls).toEqual([{ id: 'tu1', name: 'get_device', input: { device: 'sw1' } }]);
    expect(turn.usage).toEqual({ inputTokens: 1000, outputTokens: 100 });
    expect(sent[0]).toMatchObject({
      model: 'claude-opus-5-5',
      system: 'sys',
      tools: [{ name: 'get_device', description: 'One device', input_schema: FAKE_TOOLS[0].inputSchema }],
      tool_choice: { type: 'auto' },
      cache_control: { type: 'ephemeral' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      messages: [{ role: 'user', content: 'brief' }],
    });
    expect(sent[0]).not.toHaveProperty('thinking');
    expect(sent[0].output_config).not.toHaveProperty('format');

    convo.answer([{ id: 'tu1', content: '{"name":"sw1"}' }]);
    const final = await convo.finish({ schema: { type: 'object' }, instruction: 'report now' });
    expect(final.data).toEqual({ ok: true });
    const closing = sent[1];
    expect(closing.tool_choice).toEqual({ type: 'none' });
    expect(closing.output_config).toEqual({ format: { type: 'json_schema', schema: { type: 'object' } }, effort: 'medium' });
    // The assistant turn goes back unchanged (thinking block included); the
    // instruction joins the tool results in one user message.
    expect(closing.messages[1]).toEqual({ role: 'assistant', content: toolTurn([['tu1', 'get_device', { device: 'sw1' }]]).content });
    expect(closing.messages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'tu1', content: '{"name":"sw1"}' },
        { type: 'text', text: 'report now' },
      ],
    });
  });

  test('an error result is flagged; a refusal or a cut-off turn throws with the tokens spent', async () => {
    mockBetaCreate.mockImplementation(async (body) => {
      snapshot(body);
      return doneTurn();
    });
    const convo = conversation({ config: providerConfig(), system: 's', tools });
    convo.say('brief');
    convo.answer([{ id: 'x', content: 'NOT_FOUND: no device', isError: true }]);
    await convo.next();
    expect(sent[0].messages[1].content[0]).toEqual({ type: 'tool_result', tool_use_id: 'x', content: 'NOT_FOUND: no device', is_error: true });

    mockBetaCreate.mockResolvedValueOnce({ ...doneTurn(), stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] });
    await expect(convo.next()).rejects.toMatchObject({ code: 'REFUSED', usage: { inputTokens: 1000, outputTokens: 100 } });
    mockBetaCreate.mockResolvedValueOnce({ ...doneTurn(), stop_reason: 'max_tokens' });
    await expect(convo.next()).rejects.toMatchObject({ code: 'TRUNCATED' });
  });
});

describe('llm-client conversation: OpenAI-compatible', () => {
  test('function tools, tool messages, arguments that are not JSON, and a closing call with response_format', async () => {
    const reply = (message, finish = 'stop') => ({
      status: 200,
      data: { model: 'llama3', choices: [{ finish_reason: finish, message }], usage: { prompt_tokens: 500, completion_tokens: 50 } },
    });
    mockAxiosPost
      .mockImplementationOnce(async (url, body) => {
        snapshot(body);
        return reply({
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'get_device', arguments: '{"device":"sw1"}' } },
            { id: 'c2', type: 'function', function: { name: 'get_device', arguments: '{oops' } },
          ],
        }, 'tool_calls');
      })
      .mockImplementationOnce(async (url, body) => {
        snapshot(body);
        return reply({ role: 'assistant', content: '{"ok":true}' });
      });
    const config = providerConfig({ provider: 'openai-compatible', baseUrl: 'http://ollama:11434/v1', apiKey: null, model: 'llama3' });
    const convo = conversation({ config, system: 'sys', tools: [FAKE_TOOLS[0]] });
    convo.say('brief');
    const turn = await convo.next();
    expect(mockAxiosPost.mock.calls[0][0]).toBe('http://ollama:11434/v1/chat/completions');
    expect(sent[0]).toMatchObject({
      model: 'llama3',
      tool_choice: 'auto',
      tools: [{ type: 'function', function: { name: 'get_device', description: 'One device', parameters: FAKE_TOOLS[0].inputSchema } }],
      messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'brief' }],
    });
    expect(turn.calls).toEqual([
      { id: 'c1', name: 'get_device', input: { device: 'sw1' } },
      { id: 'c2', name: 'get_device', input: null },
    ]);

    convo.answer([{ id: 'c1', content: '{}' }, { id: 'c2', content: 'INVALID_ARGUMENTS', isError: true }]);
    const final = await convo.finish({ schema: { type: 'object' }, instruction: 'report now' });
    expect(final).toMatchObject({ data: { ok: true }, model: 'llama3', usage: { inputTokens: 500, outputTokens: 50 } });
    expect(sent[1]).toMatchObject({
      tool_choice: 'none',
      response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: { type: 'object' } } },
    });
    expect(sent[1].messages.slice(2)).toEqual([
      { role: 'assistant', content: null, tool_calls: expect.any(Array) },
      { role: 'tool', tool_call_id: 'c1', content: '{}' },
      { role: 'tool', tool_call_id: 'c2', content: 'Error: INVALID_ARGUMENTS' },
      { role: 'user', content: 'report now' },
    ]);
  });
});

describe('AI Investigate step', () => {
  test('validateConfig: the shared checks plus the step limits', () => {
    const ok = { outputKey: 'probe', prompt: 'Why is sw1 down?' };
    expect(investigate.validateConfig(ok)).toEqual([]);
    expect(investigate.validateConfig({ ...ok, maxTurns: 8, maxRunTokens: 200000, timeoutMinutes: 5, cooldownMinutes: '' })).toEqual([]);
    expect(investigate.validateConfig({ ...ok, maxTurns: 0 })).toEqual(['rounds must be a whole number from 1 to 20']);
    expect(investigate.validateConfig({ ...ok, maxRunTokens: 1000 })).toEqual([expect.stringContaining('token budget')]);
    expect(investigate.validateConfig({ ...ok, timeoutMinutes: 2.5 })).toEqual([expect.stringContaining('time limit')]);
    expect(investigate.validateConfig({ prompt: '' })).toEqual(expect.arrayContaining(['prompt is required', expect.stringContaining('answer name')]));
  });

  test('the answer schema adds the report; normalizeAnswer clamps and falls back to the summary', () => {
    const schema = investigate.answerSchema({ labels: ['upstream'], maxSeverity: 'warning' });
    expect(schema.required).toEqual(['report', 'summary', 'severity', 'label', 'findings', 'confidence']);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.severity.enum).toEqual(['info', 'warning']);
    const answer = investigate.normalizeAnswer({ ...VERDICT, report: '' }, { maxSeverity: 'warning', labels: ['Upstream'] });
    expect(answer).toMatchObject({ severity: 'warning', label: 'Upstream', report: VERDICT.summary });
    expect(investigate.normalizeAnswer({ ...VERDICT, report: 'x'.repeat(9000) }, {}).report).toHaveLength(AI_INVESTIGATION.MAX_REPORT_CHARS);
  });

  test('the brief names the run by id and the limits; the closing request says why it stopped', () => {
    const brief = investigate.buildBrief({
      automation: { name: 'Triage' },
      device: { id: 'd1', name: 'sw1', ipAddress: '10.0.0.2' },
      alert: { id: 'a1', rule: 'device.offline', severity: 'critical', title: 'sw1 offline', status: 'open' },
    }, { prompt: '  Why?  ' }, investigate.limitsOf({ maxTurns: 3 }));
    expect(brief).toContain('<instructions>\nWhy?\n</instructions>');
    expect(brief).toContain('"device":{"id":"d1","name":"sw1"}');
    expect(brief).toContain('"alert":{"id":"a1"');
    expect(brief).not.toContain('10.0.0.2');
    expect(brief).toContain('Up to 3 rounds');
    expect(investigate.finalInstruction('turns', {})).toContain('round limit');
    expect(investigate.finalInstruction('done', { labels: ['a'] })).toContain('- label:');
    expect(investigate.finalInstruction('done', {})).not.toContain('- label:');
  });
});

describe('engine: AI Investigate', () => {
  const node = (id, type, subtype, config = {}) => ({ id, type, data: { label: id, [`${type}Type`]: subtype, config } });
  const edge = (source, target, sourceHandle) => ({ id: `${source}-${target}`, source, target, sourceHandle });
  const device = { id: 'd1', name: 'sw1', vendor: 'aruba', platform: 'aos-cx', pingStatus: 'offline' };
  const SECRET_DATA = 'client-aa:bb:cc:dd:ee:ff';
  const automationWith = (stepConfig = {}) => ({
    id: 'auto1',
    name: 'Triage',
    elements: [
      node('t', 'trigger', 'manual'),
      node('ai', 'action', 'ai-investigate', { outputKey: 'probe', prompt: 'Why is it down?', labels: ['hardware', 'upstream'], maxSeverity: 'warning', cooldownMinutes: 0, ...stepConfig }),
      node('check', 'condition', 'step-output', { step: 'probe', field: 'label', operator: '=', value: 'upstream' }),
      node('raise', 'action', 'raise-alert', { key: 'probe', title: '{{steps.probe.summary}}', message: '{{steps.probe.report}}' }),
      edge('t', 'ai'), edge('ai', 'check'), edge('check', 'raise', 'true'),
    ],
  });
  // Answer the model's turns in order, recording each request.
  const script = (...turns) => {
    mockBetaCreate.mockImplementation(async (body) => {
      snapshot(body);
      const next = turns[Math.min(sent.length - 1, turns.length - 1)];
      return typeof next === 'function' ? next(body) : next;
    });
  };

  beforeEach(() => {
    jest.spyOn(aiConfig, 'current').mockResolvedValue(providerConfig());
    mockCallTool.mockImplementation(async (name) => {
      if (name === 'where_is') throw new ToolError('UNKNOWN_TOOL', 'No tool named where_is');
      return { tool: name, seen: SECRET_DATA };
    });
  });

  test('rounds of tools, then the report: the answer feeds later steps, run history keeps names and sizes only', async () => {
    script(
      toolTurn([['tu1', 'get_device', { device: 'd1' }], ['tu2', 'device_history', { device: 'd1' }]]),
      toolTurn([['tu3', 'where_is', { query: 'aa:bb' }]]),
      doneTurn('I have enough.'),
      finalTurn(VERDICT),
    );
    const { status, results } = await run(automationWith(), { device, executionId: 'e1' });
    expect(status).toBe('success');
    const step = results.find((r) => r.nodeId === 'ai');
    expect(step.result).toMatchObject({
      summary: VERDICT.summary,
      severity: 'warning', // clamped to the step maximum
      label: 'upstream',
      report: VERDICT.report,
      ai: {
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        calls: 4,
        turns: 3,
        inputTokens: 5000,
        outputTokens: 700,
        stoppedBy: 'done',
        tools: [
          { turn: 1, tool: 'get_device', chars: expect.any(Number) },
          { turn: 1, tool: 'device_history', chars: expect.any(Number) },
          { turn: 2, tool: 'where_is', code: 'UNKNOWN_TOOL' },
        ],
      },
    });
    // Neither what the tools returned nor what the model asked with is kept.
    expect(JSON.stringify(results)).not.toContain(SECRET_DATA);
    expect(JSON.stringify(results)).not.toContain('aa:bb');

    // Tools offered: the provider's classes only; calls scoped and audited as automation reads.
    expect(sent[0].tools.map((t) => t.name)).toEqual(['get_device', 'device_history', 'device_neighbors']);
    expect(mockCallTool).toHaveBeenCalledWith('get_device', { device: 'd1' }, expect.objectContaining({
      via: 'automation', access: { role: 'operator', dataClasses: ['inventory', 'network'], deviceScope: null }, user: { id: 'u1', role: 'operator' },
    }));
    // The model saw the results, and the refused call as an error.
    const lastRound = sent[2].messages[4].content;
    expect(lastRound[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu3', is_error: true, content: expect.stringContaining('UNKNOWN_TOOL') });
    expect(sent[1].messages[2].content[0].content).toContain(SECRET_DATA);
    expect(sent[3].tool_choice).toEqual({ type: 'none' });

    expect(results.find((r) => r.nodeId === 'check').result).toBe('true');
    expect(mockAlerts.raise).toHaveBeenCalledWith('automation.raised', expect.objectContaining({ title: VERDICT.summary, message: VERDICT.report }));
    expect(mockPrisma.aiUsage.upsert).toHaveBeenCalledTimes(5); // the started step, then its 4 calls
    expect(mockAudit.record).toHaveBeenCalledWith(expect.objectContaining({
      action: 'ai.llm-call', entityId: 'auto1', userId: 'u1', changes: expect.objectContaining({ step: 'investigate', ok: true, calls: 4, executionId: 'e1' }),
    }));
  });

  test('the round limit: the last round\'s tools still run, then the report is asked for', async () => {
    script(toolTurn([['tu1', 'get_device', { device: 'd1' }]]), finalTurn(VERDICT));
    const { results } = await run(automationWith({ maxTurns: 1 }), { device });
    expect(results.find((r) => r.nodeId === 'ai').result.ai).toMatchObject({ turns: 1, calls: 2, stoppedBy: 'turns' });
    expect(mockCallTool).toHaveBeenCalledTimes(1);
    const instruction = sent[1].messages[2].content.at(-1).text;
    expect(instruction).toContain('round limit');
  });

  test('more calls than a round allows: the extra ones are refused, not run', async () => {
    const calls = Array.from({ length: AI_INVESTIGATION.MAX_CALLS_PER_TURN + 2 }, (_, i) => [`tu${i}`, 'get_device', { device: `d${i}` }]);
    script(toolTurn(calls), doneTurn(), finalTurn(VERDICT));
    const { results } = await run(automationWith(), { device });
    expect(mockCallTool).toHaveBeenCalledTimes(AI_INVESTIGATION.MAX_CALLS_PER_TURN);
    const trail = results.find((r) => r.nodeId === 'ai').result.ai.tools;
    expect(trail.filter((t) => t.code === 'NOT_RUN')).toHaveLength(2);
    expect(sent[1].messages[2].content.at(-1)).toMatchObject({ is_error: true, content: expect.stringContaining('at most') });
  });

  test('the token budget and the data cap end the investigation early', async () => {
    script(toolTurn([['tu1', 'get_device', { device: 'd1' }]], { usage: usageOf(19000, 1000) }), finalTurn(VERDICT));
    let outcome = await run(automationWith({ maxRunTokens: 20000 }), { device });
    expect(outcome.results.find((r) => r.nodeId === 'ai').result.ai.stoppedBy).toBe('tokens');

    sent.length = 0;
    jest.spyOn(aiConfig, 'current').mockResolvedValue(providerConfig({ maxContextChars: 2000 }));
    mockCallTool.mockResolvedValue({ big: 'x'.repeat(5000) });
    script(toolTurn([['tu1', 'get_device', { device: 'd1' }], ['tu2', 'device_history', { device: 'd1' }]]), finalTurn(VERDICT));
    outcome = await run(automationWith(), { device: { ...device, id: 'd9' } });
    const ai = outcome.results.find((r) => r.nodeId === 'ai').result.ai;
    expect(ai.stoppedBy).toBe('data');
    expect(ai.tools).toEqual([
      { turn: 1, tool: 'get_device', chars: expect.any(Number), cut: true },
      { turn: 1, tool: 'device_history', code: 'NOT_RUN' },
    ]);
    expect(sent[0].messages.length).toBe(1);
    expect(sent[1].messages[2].content[0].content.length).toBeLessThan(2100);
  });

  test('an investigation that read a config diff is marked; a refused one is not', async () => {
    jest.spyOn(aiConfig, 'current').mockResolvedValue(providerConfig({ dataClasses: ['inventory', 'config'] }));
    mockVisibleTools.mockReturnValue([{ name: 'config_diff', description: 'Diff', dataClass: 'config', inputSchema: { type: 'object', properties: {} } }]);
    script(toolTurn([['tu1', 'config_diff', { device: 'd1' }]]), doneTurn(), finalTurn(VERDICT));
    const read = await run(automationWith(), { device });
    expect(read.results.find((r) => r.nodeId === 'ai').result.ai.readConfig).toBe(true);

    mockCallTool.mockRejectedValueOnce(new ToolError('NOT_FOUND', 'no backup'));
    script(toolTurn([['tu1', 'config_diff', { device: 'd9' }]]), doneTurn(), finalTurn(VERDICT));
    const refused = await run(automationWith(), { device: { ...device, id: 'd9' } });
    expect(refused.results.find((r) => r.nodeId === 'ai').result.ai).not.toHaveProperty('readConfig');
    mockVisibleTools.mockImplementation((access) => FAKE_TOOLS.filter((t) => access.dataClasses.includes(t.dataClass)));
  });

  test('a report that misses the format is asked for once more, with the same history', async () => {
    script(
      toolTurn([['tu1', 'get_device', { device: 'd1' }]]),
      doneTurn(),
      { ...finalTurn({}), stop_reason: 'schema_enforcement_failed', content: [] },
      finalTurn(VERDICT),
    );
    const { status, results } = await run(automationWith(), { device });
    expect(status).toBe('success');
    expect(results.find((r) => r.nodeId === 'ai').result).toMatchObject({ report: VERDICT.report, ai: { calls: 4, turns: 2, stoppedBy: 'done' } });
    expect(sent[3].messages).toEqual(sent[2].messages);
  });

  test('a turn that stopped in the middle of a tool call runs nothing', async () => {
    script(toolTurn([['tu1', 'get_device', { device: 'd1' }]], { stop_reason: 'model_context_window_exceeded' }), finalTurn(VERDICT));
    const { status, results } = await run(automationWith(), { device });
    expect(status).toBe('failed');
    expect(results.find((r) => r.nodeId === 'ai').error).toContain('middle of a tool call');
    expect(mockCallTool).not.toHaveBeenCalled();
  });

  test('AI turned off between rounds: the step fails and makes no further call', async () => {
    const current = jest.spyOn(aiConfig, 'current');
    current.mockResolvedValueOnce(providerConfig()).mockResolvedValue(providerConfig({ enabled: false }));
    script(toolTurn([['tu1', 'get_device', { device: 'd1' }]]), finalTurn(VERDICT));
    const { status, results } = await run(automationWith(), { device });
    expect(status).toBe('failed');
    expect(results.find((r) => r.nodeId === 'ai').error).toContain('turned off');
    expect(mockBetaCreate).toHaveBeenCalledTimes(1);
    expect(mockAudit.record).toHaveBeenCalledWith(expect.objectContaining({
      action: 'ai.llm-call', changes: expect.objectContaining({ ok: false, code: 'DISABLED', calls: 1, turns: 1 }),
    }));
  });

  describe('stopping a call in flight', () => {
    let Anthropic;
    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      ({ default: Anthropic } = require('@anthropic-ai/sdk'));
      // A call that only ends when its signal aborts.
      mockBetaCreate.mockImplementation((body, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Anthropic.APIUserAbortError('aborted')));
      }));
    });
    afterEach(() => jest.useRealTimers());

    test('a cancelled run: the watch sees the stop request and aborts the call', async () => {
      let asked = 0;
      // The engine asks once before the step (go on); the step's watch asks next (stop).
      const pending = run(automationWith(), { device, shouldStop: async () => ++asked > 1 });
      await jest.advanceTimersByTimeAsync(0);
      expect(mockBetaCreate).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(5000);
      const { status, results } = await pending;
      expect(status).toBe('cancelled');
      expect(results.find((r) => r.nodeId === 'ai')).toMatchObject({ status: 'cancelled', reason: 'The run was cancelled' });
      expect(mockPrisma.aiUsage.upsert).toHaveBeenCalledTimes(2); // the started step, and the aborted call as a failure
    });

    test('the time limit aborts the call and fails the step with the reason', async () => {
      const pending = run(automationWith({ timeoutMinutes: 1 }), { device });
      await jest.advanceTimersByTimeAsync(61 * 1000);
      const { status, results } = await pending;
      expect(status).toBe('failed');
      expect(results.find((r) => r.nodeId === 'ai').error).toBe('The investigation ran past its time limit (1 min)');
      expect(mockAudit.record).toHaveBeenCalledWith(expect.objectContaining({ changes: expect.objectContaining({ ok: false, code: 'TIMEOUT' }) }));
    });
  });

  test('a viewer owner gets no config tools; validate knows the node', async () => {
    mockPrisma.automation.findUnique.mockResolvedValueOnce({ userId: 'u2', createdBy: { id: 'u2', role: 'viewer' } });
    jest.spyOn(aiConfig, 'current').mockResolvedValue(providerConfig({ dataClasses: ['inventory', 'identity'] }));
    script(doneTurn(), finalTurn(VERDICT));
    await run(automationWith(), { device });
    expect(mockVisibleTools).toHaveBeenCalledWith({ role: 'viewer', dataClasses: ['inventory', 'identity'], deviceScope: null });
    expect(sent[0].tools.map((t) => t.name)).toEqual(['get_device', 'device_history', 'where_is']);
    expect(validate(automationWith().elements).errors).toEqual([]);
    expect(validate(automationWith({ maxTurns: 99 }).elements).errors).toEqual(['"ai": rounds must be a whole number from 1 to 20']);
  });
});
