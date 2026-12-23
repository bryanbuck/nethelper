/**
 * Phase 4d: tokens in place of MACs, IPs, usernames and client hostnames
 * before anything goes to the model (services/ai/pseudonymize.js), and the
 * real values back in tool arguments and answers (the shared Investigate
 * loop, used by AI Investigate and the Ask panel).
 */

const mockSaid = [];
const mockSystems = [];
let mockFinal = null;
let mockTurns = [];
jest.mock('../../src/services/ai/llm-client', () => ({
  conversation: ({ system }) => {
    mockSystems.push(system);
    let i = 0;
    return {
      say: (text) => mockSaid.push(text),
      next: async () => ({ calls: mockTurns[i++] || [], model: 'm', usage: { inputTokens: 1, outputTokens: 1 } }),
      answer: (results) => mockSaid.push(...results.map((r) => r.content)),
      finish: async () => mockFinal(),
    };
  },
}));
const mockCallTool = jest.fn(async () => ({
  clients: [{ mac: 'aa:bb:cc:dd:ee:01', ip: '10.1.2.3', username: 'bob', hostname: 'Bobs-iPhone', vendor: 'Apple', firmwareVersion: '8.10.0.2' }],
  switch: { name: 'core-sw' },
}));
jest.mock('../../src/services/ai/tools', () => {
  const actual = jest.requireActual('../../src/services/ai/tools/registry');
  return { ...actual, callTool: (...a) => mockCallTool(...a), visibleTools: () => [{ name: 'where_is', dataClass: 'identity' }] };
});
jest.mock('../../src/services/ai/ai-config.service', () => ({ current: jest.fn(async () => ({ enabled: true, callsPerHour: 1000 })) }));
jest.mock('../../src/services/alert.service', () => ({ raise: jest.fn(), clear: jest.fn() }));
jest.mock('../../src/config/database', () => ({ getPrisma: () => ({ aiUsage: { upsert: jest.fn(async () => ({})), aggregate: jest.fn(async () => ({ _sum: {} })), findMany: jest.fn(async () => []) } }) }));

const { Pseudonymizer, PROMPT_NOTE } = require('../../src/services/ai/pseudonymize');
const investigate = require('../../src/services/ai/investigate');

describe('Pseudonymizer', () => {
  test('addresses in text become stable tokens, whatever their format', () => {
    const p = new Pseudonymizer();
    expect(p.text('aa:bb:cc:dd:ee:01 then AA-BB-CC-DD-EE-01 then aabb.ccdd.ee01 at 10.1.2.3, again 10.1.2.3'))
      .toBe('MAC#1 then MAC#1 then MAC#1 at IP#1, again IP#1');
    expect(p.text('fe80::1 and 2001:db8:0:0:1:0:0:1 in 10.1.2.0/24')).toBe('IP#3 and IP#4 in IP#2/24'); // IPv4 is replaced before IPv6
  });

  test('leaves what is not an address', () => {
    const p = new Pseudonymizer();
    const text = 'at 2026-12-11T10:02:03.000Z, time 10:02, mask 255.255.255.0, id 00000000-0000-4000-8000-000000000001, port 1/1/1, ge-0/0/1, std::vector';
    expect(p.text(text)).toBe(text);
    expect(p.summary()).toEqual({});
  });

  test('tool results: names by field, bare-hex MACs, versions kept', () => {
    const p = new Pseudonymizer();
    const out = p.json({ macAddress: 'aabbccddee01', owner: 'Ana Silva', hostname: 'Bobs-iPhone', user: 'bob', firmwareVersion: '8.10.0.2', name: 'core-sw', id: '10.1.1.1', note: 'uplink to 10.0.0.1' });
    expect(out).toEqual({ macAddress: 'MAC#1', owner: 'USER#1', hostname: 'HOST#1', user: 'USER#2', firmwareVersion: '8.10.0.2', name: 'core-sw', id: '10.1.1.1', note: 'uplink to IP#1' });
    expect(p.summary()).toEqual({ mac: 1, ip: 1, user: 2, host: 1 });
  });

  test('restores tokens anywhere in an answer; unknown tokens stay', () => {
    const p = new Pseudonymizer();
    p.text('aa:bb:cc:dd:ee:01 at 10.1.2.3');
    expect(p.restoreDeep({ summary: 'MAC#1 moved; IP#1 answers', findings: ['IP#1', 'IP#7'], n: 2 }))
      .toEqual({ summary: 'aa:bb:cc:dd:ee:01 moved; 10.1.2.3 answers', findings: ['10.1.2.3', 'IP#7'], n: 2 });
  });
});

describe('hide(): names already hidden, in text', () => {
  const known = () => {
    const p = new Pseudonymizer();
    p.json([{ username: 'bob' }, { username: 'user' }, { hostname: 'bob-laptop' }, { hostname: 'a.b(c' }]);
    return p;
  };

  test('whole names only, the longest first, any case, tokens left alone', () => {
    expect(known().hide('Bob on bob-laptop (a.b(c), not bobby; user is USER#2 at 10.1.2.3'))
      .toBe('USER#1 on HOST#1 (HOST#2), not bobby; USER#2 is USER#2 at IP#1');
  });

  test('another run\'s names can be adopted; nothing known leaves names as they are', () => {
    const p = new Pseudonymizer();
    expect(p.hide('bob at 10.1.2.3')).toBe('bob at IP#1');
    p.adoptNames(known());
    expect(p.hide('bob at 10.1.2.3')).toBe('USER#1 at IP#1');
    expect(p.restore('USER#1')).toBe('bob');
  });
});

describe('the Investigate loop with pseudonymize on', () => {
  const live = { pseudonymize: true, maxContextChars: 60000, timeoutSeconds: 60, enabled: true, callsPerHour: 1000 };
  const run = (liveConfig) => {
    const stop = { signal: new AbortController().signal, state: {} };
    const inv = investigate.newInvestigation({ provider: liveConfig, model: 'm', limits: { maxTurns: 4, maxRunTokens: 100000, timeoutMinutes: 1 }, stop });
    return investigate.runLoop(inv, liveConfig, {
      access: { role: 'operator', dataClasses: ['identity'] },
      user: { id: 'u1', role: 'operator' },
      via: 'ask',
      system: 'SYS',
      brief: 'Where is aa:bb:cc:dd:ee:01 (last seen at 10.1.2.3)?',
      schema: {},
      instruction: () => 'answer',
    }).then((final) => ({ final, inv }));
  };

  beforeEach(() => {
    mockSaid.length = 0;
    mockSystems.length = 0;
    mockCallTool.mockClear();
    mockTurns = [[{ id: 't1', name: 'where_is', input: { query: 'MAC#1' } }]];
    mockFinal = async () => ({ data: { answer: 'MAC#1 (USER#1 on HOST#1) is at IP#1 on core-sw' }, model: 'm', usage: { inputTokens: 1, outputTokens: 1 } });
  });

  test('the model sees tokens only; the tool gets and the answer shows the real values', async () => {
    const { final, inv } = await run(live);
    expect(mockSaid[0]).toBe('Where is MAC#1 (last seen at IP#1)?');
    expect(mockSystems[0]).toBe(`SYS\n${PROMPT_NOTE}`);
    expect(mockCallTool).toHaveBeenCalledWith('where_is', { query: 'aa:bb:cc:dd:ee:01' }, expect.any(Object));
    const result = mockSaid[1];
    expect(result).not.toMatch(/aa:bb|10\.1\.2\.3|bob|Bobs-iPhone/);
    expect(result).toContain('"username":"USER#1"');
    expect(result).toContain('"firmwareVersion":"8.10.0.2"');
    expect(final.data.answer).toBe('aa:bb:cc:dd:ee:01 (bob on Bobs-iPhone) is at 10.1.2.3 on core-sw');
    expect(inv.aiRecord(live).pseudonymized).toEqual({ mac: 1, ip: 1, user: 1, host: 1 });
  });

  test('a failed tool call does not send the restored argument back', async () => {
    const { ToolError } = require('../../src/services/ai/tools');
    mockTurns = [
      [{ id: 't1', name: 'where_is', input: { query: 'MAC#1' } }],
      [{ id: 't2', name: 'where_is', input: { query: 'USER#1 IP#1' } }],
    ];
    mockCallTool.mockImplementationOnce(mockCallTool.getMockImplementation())
      .mockImplementationOnce(async (name, { query }) => { throw new ToolError('NOT_FOUND', `No device matches "${query}"`); });
    await run(live);
    expect(mockCallTool).toHaveBeenLastCalledWith('where_is', { query: 'bob 10.1.2.3' }, expect.any(Object));
    expect(mockSaid[2]).toBe('NOT_FOUND: No device matches "USER#1 IP#1"');
  });

  test('off: everything goes as it is', async () => {
    mockTurns = [[{ id: 't1', name: 'where_is', input: { query: 'aa:bb:cc:dd:ee:01' } }]];
    const { inv } = await run({ ...live, pseudonymize: false });
    expect(mockSaid[0]).toContain('aa:bb:cc:dd:ee:01');
    expect(mockSystems[0]).toBe('SYS');
    expect(mockSaid[1]).toContain('"username":"bob"');
    expect(inv.aiRecord(live).pseudonymized).toBeUndefined();
  });
});
