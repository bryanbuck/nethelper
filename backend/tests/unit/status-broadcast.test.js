/**
 * utils/status-broadcast: a lone device status change is one event at once;
 * a burst is one batched event per window, in order.
 */
const { StatusBroadcaster, BATCH_MS, MAX_PER_EVENT } = require('../../src/utils/status-broadcast');

const update = (i) => ({ deviceId: `d${i}`, status: 'offline' });

let emit;
let broadcaster;
beforeEach(() => {
  jest.useFakeTimers();
  emit = jest.fn();
  broadcaster = new StatusBroadcaster({ emit });
});
afterEach(() => {
  broadcaster.reset();
  jest.useRealTimers();
});

test('a lone change goes out at once, as the single event', () => {
  broadcaster.send(update(1));
  expect(emit.mock.calls).toEqual([['device:status:update', update(1)]]);
  jest.advanceTimersByTime(BATCH_MS * 3);
  expect(emit).toHaveBeenCalledTimes(1);

  // Long after, the next one is at once again.
  broadcaster.send(update(2));
  expect(emit).toHaveBeenLastCalledWith('device:status:update', update(2));
});

test('a burst: the first at once, the rest together at the end of the window, in order', () => {
  for (let i = 0; i < 300; i += 1) broadcaster.send(update(i));
  expect(emit).toHaveBeenCalledTimes(1);

  jest.advanceTimersByTime(BATCH_MS);
  expect(emit).toHaveBeenCalledTimes(2);
  const [event, payload] = emit.mock.calls[1];
  expect(event).toBe('device:status:updates');
  expect(payload.updates.map((u) => u.deviceId)).toEqual(Array.from({ length: 299 }, (_, i) => `d${i + 1}`));
});

test('a burst that keeps going is one event per window; one straggler is a single event', () => {
  broadcaster.send(update(0));
  broadcaster.send(update(1));
  broadcaster.send(update(2));
  jest.advanceTimersByTime(BATCH_MS);
  broadcaster.send(update(3)); // the window after a batch is still open
  expect(emit).toHaveBeenCalledTimes(2);
  jest.advanceTimersByTime(BATCH_MS);
  expect(emit.mock.calls[2]).toEqual(['device:status:update', update(3)]);
});

test('a very large burst is split, and a failing socket never throws', () => {
  broadcaster.send(update(0));
  for (let i = 1; i <= MAX_PER_EVENT + 10; i += 1) broadcaster.send(update(i));
  jest.advanceTimersByTime(BATCH_MS);
  expect(emit.mock.calls.slice(1).map(([, p]) => p.updates.length)).toEqual([MAX_PER_EVENT, 10]);

  const broken = new StatusBroadcaster({ emit: () => { throw new Error('no socket'); } });
  expect(() => broken.send(update(1))).not.toThrow();
  broken.reset();
});
