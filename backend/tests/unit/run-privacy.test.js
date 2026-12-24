/** Run history for people who may not read configurations (services/automation/run-privacy.js). */
const { forRole, withoutConfig, readConfig, HIDDEN_ERROR } = require('../../src/services/automation/run-privacy');

const step = (nodeId, extra = {}) => ({ nodeId, label: nodeId, type: 'action:x', status: 'ok', ...extra });
const answer = (ai) => ({ summary: 'snmp community changed', severity: 'warning', ai });
const run = (results, extra = {}) => ({ id: 'e1', status: 'success', error: null, output: { trigger: 'manual', results }, ...extra });

const marked = run([
  step('t'),
  step('before', { result: { alertId: 'a1' } }),
  step('ai', { result: answer({ model: 'm', readConfig: true }) }),
  step('check', { result: 'true' }),
  step('ask', { status: 'waiting', reason: 'snmp community changed. Back it up?' }),
  step('ok', { result: 'true', detail: { decision: 'approved', by: 'Ana', at: 'x', note: 'the community is fine' } }),
  step('mail', { status: 'failed', error: 'no route for "snmp community changed"' }),
], { status: 'failed', error: 'mail: no route for "snmp community changed"' });

test('operators and admins see the run as it is', () => {
  expect(forRole(marked, 'operator')).toBe(marked);
  expect(forRole(marked, 'admin')).toBe(marked);
});

test('a viewer sees names, statuses and branches from the config-based answer on', () => {
  const seen = forRole(marked, 'viewer');
  expect(JSON.stringify(seen)).not.toContain('community');
  expect(seen.error).toBe(HIDDEN_ERROR);
  const { results } = seen.output;
  expect(results.slice(0, 2)).toEqual(marked.output.results.slice(0, 2));
  expect(results[2]).toEqual({ nodeId: 'ai', label: 'ai', type: 'action:x', status: 'ok', hidden: true });
  expect(results[3]).toMatchObject({ result: 'true', hidden: true });
  expect(results[5].detail).toEqual({ decision: 'approved', by: 'Ana', at: 'x' });
  expect(marked.output.results[2].result.summary).toContain('community'); // the stored run is untouched
});

test('a run whose AI answers read no config, or without any output, is left alone', () => {
  const plain = run([step('ai', { result: answer({ model: 'm' }) })]);
  expect(forRole(plain, 'viewer')).toBe(plain);
  expect(readConfig(plain.output.results)).toBe(false);
  for (const r of [null, undefined, { id: 'e2', output: null }, { id: 'e3' }]) expect(withoutConfig(r)).toBe(r);
});

test('an error from before the config-based answer stays readable', () => {
  const early = run([step('first', { status: 'failed', error: 'no device' }), step('ai', { result: answer({ readConfig: true }) })], { error: 'first: no device' });
  expect(forRole(early, 'viewer').error).toBe('first: no device');
});
