/**
 * Per-device session gate (utils/device-gate.js) and the bounded pool
 * (utils/pool.js).
 */
jest.mock('../../src/utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() }));

const { DeviceGate } = require('../../src/utils/device-gate');
const { mapPool } = require('../../src/utils/pool');

const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

describe('device gate', () => {
  test('a third session to one device waits for a slot; another device does not', async () => {
    const gate = new DeviceGate({ limit: 2, maxWaitMs: 60000 });
    const sw1 = { id: 'sw1' };
    const holds = [deferred(), deferred(), deferred()];
    const started = [];
    const runs = holds.map((hold, i) => gate.run(sw1, async () => { started.push(i); await hold.promise; return i; }));
    await tick();
    expect(started).toEqual([0, 1]);
    expect(gate.stats()).toMatchObject({ devices: 1, active: 2, waiting: 1 });

    let other = false;
    await gate.run({ id: 'sw2' }, async () => { other = true; });
    expect(other).toBe(true);

    holds[0].resolve();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    holds[1].resolve();
    holds[2].resolve();
    expect(await Promise.all(runs)).toEqual([0, 1, 2]);
    expect(gate.stats()).toMatchObject({ devices: 0, active: 0, waiting: 0, waited: 1, forced: 0 });
  });

  test('a failing session gives its slot back', async () => {
    const gate = new DeviceGate({ limit: 1, maxWaitMs: 60000 });
    await expect(gate.run({ id: 'sw1' }, async () => { throw new Error('refused'); })).rejects.toThrow('refused');
    await expect(gate.run({ id: 'sw1' }, async () => 'ok')).resolves.toBe('ok');
    expect(gate.stats().devices).toBe(0);
  });

  test('a caller that waited too long goes ahead, and the count still settles', async () => {
    jest.useFakeTimers();
    try {
      const gate = new DeviceGate({ limit: 1, maxWaitMs: 1000 });
      const stuck = deferred();
      const first = gate.run({ id: 'sw1' }, () => stuck.promise);
      let ran = false;
      const second = gate.run({ id: 'sw1' }, async () => { ran = true; });
      await jest.advanceTimersByTimeAsync(1000);
      await second;
      expect(ran).toBe(true);
      expect(gate.stats().forced).toBe(1);
      stuck.resolve();
      await first;
      expect(gate.stats()).toMatchObject({ devices: 0, active: 0 });
    } finally {
      jest.useRealTimers();
    }
  });

  test('after a forced slot, the next release shrinks back to the limit instead of handing it on', async () => {
    jest.useFakeTimers();
    try {
      const gate = new DeviceGate({ limit: 1, maxWaitMs: 1000 });
      const stuck = deferred();
      const slow = deferred();
      const first = gate.run({ id: 'sw1' }, () => stuck.promise);
      const second = gate.run({ id: 'sw1' }, () => slow.promise);
      await jest.advanceTimersByTimeAsync(1000);
      expect(gate.stats()).toMatchObject({ active: 2, forced: 1 });
      // A third caller queues; the forced session ending must not let it in.
      const started = [];
      const third = gate.run({ id: 'sw1' }, async () => { started.push(3); });
      slow.resolve();
      await second;
      await jest.advanceTimersByTimeAsync(0);
      expect(started).toEqual([]);
      expect(gate.stats()).toMatchObject({ active: 1, waiting: 1 });
      stuck.resolve();
      await first;
      await third;
      expect(started).toEqual([3]);
      expect(gate.stats()).toMatchObject({ devices: 0, active: 0 });
    } finally {
      jest.useRealTimers();
    }
  });

  test('keys by id, else by address; a device with neither is not gated', async () => {
    const gate = new DeviceGate({ limit: 1 });
    expect(gate.keyFor({ id: 'a', ipAddress: '10.0.0.1' })).toBe('a');
    expect(gate.keyFor({ ipAddress: '10.0.0.1' })).toBe('10.0.0.1');
    await expect(gate.run({}, async () => 1)).resolves.toBe(1);
  });
});

describe('mapPool', () => {
  test('keeps at most `limit` in flight and returns settled results in order', async () => {
    let inFlight = 0;
    let peak = 0;
    const results = await mapPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await tick();
      inFlight -= 1;
      if (n === 4) throw new Error('four');
      return n * 2;
    });
    expect(peak).toBe(3);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
    expect(results[6].value).toBe(14);
    expect(results[3].reason.message).toBe('four');
  });

  test('nothing to do', async () => {
    expect(await mapPool([], 4, async () => 1)).toEqual([]);
  });
});

describe('device API status recording', () => {
  const { DeviceGate } = require('../../src/utils/device-gate');
  const svc = require('../../src/services/connection-test.service');
  let spy;
  beforeEach(() => { spy = jest.spyOn(svc, 'recordDeviceTest').mockResolvedValue(); });
  afterEach(() => spy.mockRestore());

  test('records success, throttles repeats, writes a changed outcome at once', async () => {
    const g = new DeviceGate({ limit: 2 });
    const d = { id: 'd1' };
    await g.run(d, async () => 1);
    await g.run(d, async () => 2);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1].success).toBe(true);
    await expect(g.run(d, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1][1]).toMatchObject({ success: false, message: 'boom' });
  });

  test('no id or record:false writes nothing', async () => {
    const g = new DeviceGate({ limit: 2 });
    await g.run({ ipAddress: '10.0.0.1' }, async () => 1);
    await g.run({ id: 'd2' }, async () => 1, { record: false });
    expect(spy).not.toHaveBeenCalled();
  });
});
