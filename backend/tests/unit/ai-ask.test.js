/**
 * The Ask panel (ROADMAP item 25 phase 4c): who may ask, the question run
 * with the user's own role through the shared Investigate loop, delivery to
 * the user's own socket room, one question at a time, stopping, and what is
 * audited. The model is a scripted conversation; tools are stubbed.
 */

const mockConvo = {
  turns: [],
  final: { data: { answer: 'core-sw lost its uplink at 10:02.', confidence: 'high' }, model: 'claude-opus-5-5', usage: { inputTokens: 100, outputTokens: 20 } },
  said: [],
  hold: null,
};
const mockConversationArgs = [];
jest.mock('../../src/services/ai/llm-client', () => ({
  conversation: (args) => {
    mockConversationArgs.push(args);
    let i = 0;
    return {
      say: (text) => mockConvo.said.push(text),
      next: async ({ signal }) => {
        if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'CANCELLED' });
        const hold = mockConvo.hold;
        mockConvo.hold = null; // holds the first call only
        if (hold) await hold(signal);
        const turn = mockConvo.turns[i++] || [];
        return { calls: turn, model: 'claude-opus-5-5', usage: { inputTokens: 50, outputTokens: 5 } };
      },
      answer: () => {},
      finish: async () => mockConvo.final,
    };
  },
}));

const mockCallTool = jest.fn(async () => ({ device: { name: 'core-sw', status: 'online' } }));
const mockVisibleTools = jest.fn((access) => [{ name: 'get_device', dataClass: 'inventory' }, { name: 'config_diff', dataClass: 'config' }]
  .filter((t) => access.dataClasses.includes(t.dataClass)));
jest.mock('../../src/services/ai/tools', () => {
  const actual = jest.requireActual('../../src/services/ai/tools/registry');
  return { ...actual, callTool: (...a) => mockCallTool(...a), visibleTools: (...a) => mockVisibleTools(...a) };
});

const mockConfig = { value: null };
jest.mock('../../src/services/ai/ai-config.service', () => ({ current: jest.fn(async () => mockConfig.value) }));

const mockAudit = { record: jest.fn(async () => {}) };
jest.mock('../../src/services/audit.service', () => mockAudit);
jest.mock('../../src/services/alert.service', () => ({ raise: jest.fn(), clear: jest.fn() }));

const mockPrisma = {
  aiUsage: { upsert: jest.fn(async () => ({})), findMany: jest.fn(async () => []), aggregate: jest.fn(async () => ({ _sum: {} })) },
  device: {
    findUnique: jest.fn(async ({ where }) => ({ id: where.id, name: 'core-sw' })),
    findMany: jest.fn(async () => []),
  },
};
jest.mock('../../src/config/database', () => ({ getPrisma: () => mockPrisma }));

const mockEmits = [];
jest.mock('../../src/websocket/socket.handler', () => ({
  getIO: () => ({ to: (room) => ({ emit: (event, payload) => mockEmits.push({ room, event, payload }) }) }),
}));

const ask = require('../../src/services/ai/ask.service');

const provider = (extra = {}) => ({
  enabled: true,
  provider: 'anthropic',
  apiKey: 'sk',
  model: 'claude-opus-5-5',
  timeoutSeconds: 60,
  concurrency: 2,
  callsPerHour: 1000,
  maxContextChars: 60000,
  dataClasses: ['inventory', 'network', 'config'],
  deviceScope: null,
  askMinRole: 'operator',
  ...extra,
});
const viewer = { id: 'u-viewer', role: 'viewer' };
const operator = { id: 'u-op', role: 'operator' };

/** Wait for the done event of an ask. */
async function finished(id) {
  for (let i = 0; i < 200; i += 1) {
    const done = mockEmits.find((e) => e.event === 'ai:ask:done' && e.payload.id === id);
    if (done) return done;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error('the ask never finished');
}

beforeEach(() => {
  jest.clearAllMocks();
  ask.reset();
  mockEmits.length = 0;
  mockConversationArgs.length = 0;
  mockConvo.turns = [];
  mockConvo.said = [];
  mockConvo.hold = null;
  mockConfig.value = provider();
});

describe('who may ask', () => {
  test.each([
    [null, operator, 'not-configured'],
    [provider({ enabled: false }), operator, 'disabled'],
    [provider({ askMinRole: 'off' }), { id: 'a', role: 'admin' }, 'off'],
    [provider(), viewer, 'role'],
  ])('unavailable: %#', async (config, user, reason) => {
    mockConfig.value = config;
    expect(await ask.availability(user)).toMatchObject({ available: false, reason });
    await expect(ask.start(user, { question: 'hi' })).rejects.toMatchObject({ status: 403, code: reason });
  });

  test('the day\'s questions: how many are left, and none refuses at once', async () => {
    mockConfig.value = provider({ askQuestionsPerDay: 3 });
    const asked = (runs) => mockPrisma.aiUsage.findMany.mockResolvedValueOnce([{ day: new Date(new Date().toISOString().slice(0, 10)), model: 'm', source: 'ask', sourceId: 'u-op', runs, calls: 1, inputTokens: 1, outputTokens: 1 }]);
    asked(1);
    const started = await ask.start(operator, { question: 'one more' });
    expect(started.questionsLeft).toBe(1);
    await finished(started.id);
    asked(3);
    await expect(ask.start(operator, { question: 'too many' })).rejects.toMatchObject({ status: 429, code: 'daily-limit' });
    mockConfig.value = provider();
    expect((await ask.availability(operator)).questionsLeft).toBeNull();
  });

  test('a viewer may ask when Settings → AI allows viewers', async () => {
    mockConfig.value = provider({ askMinRole: 'viewer' });
    expect(await ask.availability(viewer)).toMatchObject({ available: true });
  });
});

describe('answering', () => {
  test('runs the loop with the user\'s role, reports each tool to the user\'s room, and audits without the question', async () => {
    mockConvo.turns = [[{ id: 't1', name: 'get_device', input: { device: 'core-sw' } }]];
    const started = await ask.start(operator, {
      question: 'Why is core-sw slow?',
      history: [{ question: 'What is down?', answer: 'Nothing.' }],
      deviceId: '00000000-0000-4000-8000-000000000001',
    });
    expect(started.status).toBe('running');
    const done = await finished(started.id);
    expect(done.room).toBe('user:u-op');
    expect(done.payload).toMatchObject({ status: 'done', answer: { text: 'core-sw lost its uplink at 10:02.', confidence: 'high' }, tools: [{ turn: 1, tool: 'get_device' }] });
    expect(mockEmits.find((e) => e.event === 'ai:ask:progress')).toMatchObject({ room: 'user:u-op', payload: { id: started.id, tool: 'get_device', turn: 1 } });

    expect(mockCallTool).toHaveBeenCalledWith('get_device', { device: 'core-sw' }, expect.objectContaining({
      user: { id: 'u-op', role: 'operator' },
      access: { role: 'operator', dataClasses: ['inventory', 'network', 'config'], deviceScope: null },
      via: 'ask',
    }));
    const brief = mockConvo.said[0];
    expect(brief).toContain('<question>\nWhy is core-sw slow?\n</question>');
    expect(brief).toContain('Q: What is down?\nA: Nothing.');
    expect(brief).toContain('"lookingAt":{"device":{"id":"00000000-0000-4000-8000-000000000001","name":"core-sw"}}');

    const audit = mockAudit.record.mock.calls.find(([r]) => r.action === 'ai.llm-call')[0];
    expect(audit).toMatchObject({ entity: 'Ask', entityId: started.id, userId: 'u-op', changes: { via: 'ask', ok: true, questionChars: 20 } });
    expect(JSON.stringify(audit)).not.toContain('core-sw slow');
    expect(ask.get(operator, started.id).status).toBe('done');
  });

  test('a device outside the scope of Settings → AI is not named', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    mockConfig.value = provider({ deviceScope: { groupIds: ['g1'] } });
    const first = await ask.start(operator, { question: 'Why is it slow?', deviceId: id });
    await finished(first.id);
    expect(mockConvo.said[0]).not.toMatch(/core-sw|00000000/);
    expect(mockConvo.said[0]).toContain('outside the devices');

    mockConvo.said = [];
    mockPrisma.device.findMany.mockResolvedValueOnce([{ id }]);
    const second = await ask.start(operator, { question: 'Why is it slow?', deviceId: id });
    await finished(second.id);
    expect(mockConvo.said[0]).toContain('core-sw');
  });

  test('pseudonymize: a follow-up hides the names the earlier answer showed, and drops turns it can\'t', async () => {
    mockConfig.value = provider({ pseudonymize: true });
    mockCallTool.mockResolvedValueOnce({ clients: [{ username: 'jsmith', hostname: 'jsmith-laptop', ip: '10.9.8.7' }] });
    mockConvo.turns = [[{ id: 't1', name: 'get_device', input: { device: 'x' } }]];
    const saved = mockConvo.final;
    mockConvo.final = { ...saved, data: { answer: 'USER#1 is on HOST#1 (IP#1)', confidence: 'high' } };
    const first = await ask.start(operator, { question: 'Who is on port 5?' });
    const { payload } = await finished(first.id);
    mockConvo.final = saved;
    expect(payload.answer.text).toBe('jsmith is on jsmith-laptop (10.9.8.7)');

    mockConvo.turns = [];
    mockConvo.said = [];
    const second = await ask.start(operator, {
      question: 'Since when is jsmith there?',
      history: [
        { question: 'Older', answer: 'mdoe is on mdoe-pc' },
        { id: first.id, question: 'Who is on port 5?', answer: payload.answer.text },
      ],
    });
    await finished(second.id);
    const brief = mockConvo.said[0];
    expect(brief).not.toMatch(/jsmith|mdoe|10\.9\.8\.7/);
    expect(brief).toMatch(/A: USER#1 is on HOST#1 \(IP#1\)/);
    expect(brief).toContain('Since when is USER#1 there?');
  });

  test('a viewer\'s question gets only the tools a viewer may use', async () => {
    mockConfig.value = provider({ askMinRole: 'viewer' });
    const started = await ask.start(viewer, { question: 'What changed?' });
    await finished(started.id);
    expect(mockVisibleTools).toHaveBeenCalledWith({ role: 'viewer', dataClasses: ['inventory', 'network', 'config'], deviceScope: null });
  });

  test('one question at a time per user; another user\'s question is not found', async () => {
    let release;
    mockConvo.hold = () => new Promise((r) => { release = r; });
    const first = await ask.start(operator, { question: 'one' });
    await expect(ask.start(operator, { question: 'two' })).rejects.toMatchObject({ status: 409 });
    expect(() => ask.get({ id: 'other', role: 'admin' }, first.id)).toThrow('No such question');
    expect(() => ask.cancel({ id: 'other', role: 'admin' }, first.id)).toThrow('No such question');
    while (!release) await new Promise((r) => setImmediate(r));
    release();
    await finished(first.id);
    const second = await ask.start(operator, { question: 'two' });
    await finished(second.id);
  });

  test('Stop aborts the call in flight', async () => {
    mockConvo.hold = (signal) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'CANCELLED' })), { once: true });
    });
    const started = await ask.start(operator, { question: 'slow one' });
    ask.cancel(operator, started.id);
    const done = await finished(started.id);
    expect(done.payload).toMatchObject({ status: 'cancelled' });
    expect(mockAudit.record).toHaveBeenCalledWith(expect.objectContaining({ entity: 'Ask', changes: expect.objectContaining({ ok: false, code: 'CANCELLED' }) }));
  });

  test('a limit from Settings → AI fails the question with its reason', async () => {
    mockConfig.value = provider({ callsPerHour: 1 });
    mockConvo.turns = [[{ id: 't1', name: 'get_device', input: { device: 'x' } }]];
    const started = await ask.start(operator, { question: 'busy?' });
    const done = await finished(started.id);
    expect(done.payload).toMatchObject({ status: 'failed', error: expect.stringContaining('call cap') });
  });

  test('checks the question and history', async () => {
    await expect(ask.start(operator, { question: '  ' })).rejects.toMatchObject({ status: 400 });
    await expect(ask.start(operator, { question: 'x'.repeat(2001) })).rejects.toMatchObject({ status: 400 });
    await expect(ask.start(operator, { question: 'ok', history: 'no' })).rejects.toMatchObject({ status: 400 });
  });
});
