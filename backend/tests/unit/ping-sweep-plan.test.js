/**
 * The sweep's rules and when they loosen (services/ping-sweep-plan.js).
 */
const { sweepLevels, silentCostMs, sweepOrder, createSweepPlan } = require('../../src/services/ping-sweep-plan');

const config = (over) => ({ timeout: 2, retries: 2, interval: 60000, concurrency: 20, maxConcurrency: 40, adaptive: true, ...over });
const devices = (n, pingStatus = 'online') => Array.from({ length: n }, (_, i) => ({ id: `${pingStatus}${i}`, pingStatus }));

describe('levels', () => {
  test('normal, reduced, fast, fast+ for the defaults', () => {
    const levels = sweepLevels(config());
    expect(levels.map((l) => l.name)).toEqual(['normal', 'reduced', 'fast', 'fast+']);
    expect(levels.map((l) => silentCostMs(l))).toEqual([8000, 4000, 1000, 1000]);
    expect(levels.map((l) => l.slots)).toEqual([20, 20, 20, 40]);
    // A device already offline gets one ping at every level
    expect(levels.map((l) => silentCostMs(l, true))).toEqual([2000, 2000, 1000, 1000]);
  });

  test('adaptive off leaves the normal rules only', () => {
    expect(sweepLevels(config({ adaptive: false })).map((l) => l.name)).toEqual(['normal']);
  });

  test('a level that would change nothing is left out, and the timeout never goes under 1 s', () => {
    const levels = sweepLevels(config({ timeout: 1, maxConcurrency: 20 }));
    expect(levels.map((l) => l.name)).toEqual(['normal', 'reduced', 'fast']);
    expect(levels.every((l) => l.timeout === 1)).toBe(true);
  });
});

test('devices that answered last sweep go first, the offline ones last', () => {
  const list = [
    { id: 'off', pingStatus: 'offline' }, { id: 'warn', pingStatus: 'warning' },
    { id: 'new', pingStatus: null }, { id: 'on1', pingStatus: 'online' }, { id: 'on2', pingStatus: 'online' },
  ];
  expect(sweepOrder(list).map((d) => d.id)).toEqual(['on1', 'on2', 'new', 'warn', 'off']);
});

describe('choosing a level', () => {
  const plan = (list, over = {}) => {
    const clock = { t: 0 };
    return { clock, plan: createSweepPlan({ config: config(over.config), devices: list, priorMissRate: over.prior || 0, now: () => clock.t }) };
  };

  test('a healthy fleet stays on the normal rules, whatever its size', () => {
    const list = devices(5000);
    const { plan: p } = plan(list);
    for (const d of list.slice(0, 500)) p.firstResult(d, true);
    expect(p.level().name).toBe('normal');
    expect(p.changes()).toEqual([]);
  });

  test('a standing offline load that fits is left alone; one that does not is pinged with a shorter timeout', () => {
    expect(plan(devices(500, 'offline')).plan.level().name).toBe('normal'); // 50 s
    expect(plan(devices(600, 'offline')).plan.level().name).toBe('fast'); // 60 s at 2 s each
    expect(plan(devices(1500, 'offline')).plan.level().name).toBe('fast+');
  });

  test('a mass outage is noticed from the first results of the sweep it starts in', () => {
    const list = devices(600);
    const { plan: p, clock } = plan(list);
    expect(p.level().name).toBe('normal'); // nothing known yet
    clock.t = 2000;
    for (const d of list.slice(0, 20)) p.firstResult(d, false);
    expect(p.level().name).toBe('fast');
    expect(p.changes()[0]).toMatchObject({ level: 'fast', afterMs: 2000, remaining: 600 });
  });

  test('the next sweep starts from the last one\'s miss rate', () => {
    expect(plan(devices(600), { prior: 1 }).plan.level().name).toBe('fast');
  });

  test('a level only tightens within a sweep, and the floor is the floor', () => {
    const list = devices(10000);
    const { plan: p } = plan(list, { prior: 1 });
    expect(p.level().name).toBe('fast+');
    expect(p.atFloor()).toBe(true);
    for (const d of list) { p.firstResult(d, true); p.finished(d); }
    expect(p.level().name).toBe('fast+');
    expect(p.mode()).toBe('fast+');
  });

  test('devices already offline do not count toward the miss rate', () => {
    const list = [...devices(100), ...devices(100, 'offline')];
    const { plan: p } = plan(list);
    for (const d of list.slice(100)) p.firstResult(d, false);
    expect(p.missRate()).toBe(0);
  });

  test('adaptive off never changes the rules', () => {
    const { plan: p } = plan(devices(5000), { prior: 1, config: { adaptive: false } });
    expect(p.level().name).toBe('normal');
  });
});
