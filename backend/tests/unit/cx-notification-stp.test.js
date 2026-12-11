/**
 * CXSwitchAPI.openNotificationStream: spanning-tree topics, one per instance
 * of the last getPortState(), and a second subscribe without them when the
 * switch refuses the first.
 */
const mockSockets = [];
jest.mock('ws', () => jest.fn().mockImplementation(() => {
  const { EventEmitter } = require('events');
  const ws = new EventEmitter();
  ws.sent = [];
  ws.send = (text) => ws.sent.push(JSON.parse(text));
  ws.close = jest.fn();
  mockSockets.push(ws);
  return ws;
}));
jest.mock('../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const CXSwitchAPI = require('../../src/services/device-api/cx-switch-api');

function api() {
  const a = new CXSwitchAPI({ name: 'sw', ipAddress: '10.0.0.2' }, { username: 'u', password: 'p' });
  a.hasValidSession = () => true;
  a.sessionCookie = 'id=x';
  a.liveStpContext = { raw: { 'mstp,0': { '1/1/1': { port_state: 'Blocking', port_role: 'Backup' } } } };
  return a;
}

/** Answer the newest socket's subscribe with `reply` once it was sent. */
async function answer(reply) {
  await new Promise((r) => setImmediate(r));
  const ws = mockSockets[mockSockets.length - 1];
  ws.emit('open');
  ws.emit('message', Buffer.from(JSON.stringify(reply)));
  return ws;
}

beforeEach(() => {
  mockSockets.length = 0;
});

it('subscribes to each STP instance\'s port table and applies pushed changes', async () => {
  const a = api();
  const onUpdate = jest.fn();
  const opening = a.openNotificationStream(['1/1/1'], { onUpdate });
  const ws = await answer({ type: 'success', data: [] });
  await opening;

  const topics = ws.sent[0].topics.map((t) => t.name);
  expect(topics).toContain('/rest/v10.10/system/stp_instances/mstp,0/stp_instance_ports/*?attributes=port_state,port_role,port_inconsistent');

  ws.emit('message', Buffer.from(JSON.stringify({
    type: 'notification',
    data: [{
      topicname: topics[topics.length - 1],
      sequence_number: 2,
      resources: [{
        operation: 'modified',
        uri: '/rest/v10.10/system/stp_instances/mstp,0/stp_instance_ports/1%2F1%2F1',
        values: { port_inconsistent: { root_guard: true } },
      }],
    }],
  })));
  const pushed = onUpdate.mock.calls[onUpdate.mock.calls.length - 1][0];
  expect(pushed.updates).toEqual([{
    port: '1/1/1', operation: 'modified', stp: expect.objectContaining({ state: 'blocking', inconsistent: ['Root Guard'] }),
  }]);
});

it('subscribes again without the STP topics when the switch refuses them, and remembers', async () => {
  const a = api();
  const opening = a.openNotificationStream(['1/1/1'], {});
  await answer({ type: 'error', message: 'invalid topic' });
  const second = await answer({ type: 'success', data: [] });
  await opening;

  expect(mockSockets).toHaveLength(2);
  expect(second.sent[0].topics.some((t) => /stp_instances/.test(t.name))).toBe(false);
  expect(a.stpTopicsRefused).toBe(true);

  const again = a.openNotificationStream(['1/1/1'], {});
  const third = await answer({ type: 'success', data: [] });
  await again;
  expect(third.sent[0].topics.some((t) => /stp_instances/.test(t.name))).toBe(false);
});

it('no STP read yet: no STP topics', async () => {
  const a = api();
  a.liveStpContext = null;
  const opening = a.openNotificationStream(['1/1/1'], {});
  const ws = await answer({ type: 'success', data: [] });
  await opening;
  expect(ws.sent[0].topics.some((t) => /stp_instances/.test(t.name))).toBe(false);
});

test('an STP notification naming __proto__ or constructor changes nothing', () => {
  const { applyStpValues } = require('../../src/services/device-api/cx-live');
  const ctx = { raw: { 'mstp,0': {} } };
  expect(applyStpValues(ctx, '__proto__', '1/1/1', { polluted: true })).toBeNull();
  expect(applyStpValues(ctx, 'mstp,0', '__proto__', { polluted: true })).toBeNull();
  expect(applyStpValues(ctx, 'constructor', 'prototype', { polluted: true })).toBeNull();
  expect({}.polluted).toBeUndefined();
  expect(Object.keys(ctx.raw)).toEqual(['mstp,0']);
  expect(ctx.raw['mstp,0']).toEqual({});
  // An ordinary port still applies.
  applyStpValues(ctx, 'mstp,0', '1/1/2', { port_state: 'Blocking', port_role: 'Backup' });
  expect(ctx.raw['mstp,0']['1/1/2']).toEqual({ port_state: 'Blocking', port_role: 'Backup' });
});
