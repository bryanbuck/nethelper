/**
 * Runs an automation's builder graph (Automation.elements) once, for one
 * device or none, from its trigger.
 *
 * Nodes run in topological order. A node runs when one of its incoming
 * connections was taken: a condition takes its 'true' or 'false' outputs, a
 * failed node takes none (its branch stops) unless config.continueOnError,
 * and a disabled node passes straight through. Nodes that never run are
 * reported as skipped. context.shouldStop(), when given, is checked before
 * each step; once it returns true the rest are reported as cancelled.
 *
 * A step that names an output (def.output(config) → its key) puts what it
 * returns in ctx.steps[key] for later steps: {{steps.<key>.<field>}} in a
 * template, and Step Output conditions. A step that throws StepHeld is
 * recorded as 'held' with its reason: its branch stops, and the run does not
 * fail.
 *
 * A step that throws StepWaiting (User Approval) is recorded as 'waiting':
 * its branch pauses while the others go on, and the run's status is
 * 'waiting' with `state` to go on from. run(..., { resume, decisions })
 * continues such a run: steps that finished keep their results, the
 * decided approvals take their branch, and the rest run as usual.
 */

const { parseGraph, nodeKey, subtypeOf, isEnabled, nodeLabel } = require('./graph');
const { NODES } = require('./nodes');
const { StepHeld, StepWaiting } = require('./errors');

// Results a resumed run keeps; any other step is looked at again.
const FINISHED = new Set(['ok', 'failed', 'held', 'disabled']);

/** id → the ids of every step before it (graph.order is topological). */
function ancestorsOf(graph) {
  const result = new Map();
  for (const node of graph.order) {
    const set = new Set();
    for (const e of graph.edges) {
      if (e.target !== node.id) continue;
      set.add(e.source);
      for (const a of result.get(e.source) || []) set.add(a);
    }
    result.set(node.id, set);
  }
  return (id) => result.get(id) || new Set();
}

/**
 * Checks across steps: output names are unique, and a step that reads
 * another's output (def.reads(config) → key) comes after it.
 */
function validateOutputs(graph, errors) {
  const producers = new Map();
  for (const node of graph.nodes.filter(isEnabled)) {
    const key = NODES[nodeKey(node)]?.output?.(node.data.config || {});
    if (!key) continue;
    if (producers.has(key)) errors.push(`"${nodeLabel(node)}" and "${nodeLabel(producers.get(key))}" both name their answer "${key}"`);
    else producers.set(key, node);
  }
  const ancestors = ancestorsOf(graph);
  for (const node of graph.nodes.filter(isEnabled)) {
    const key = NODES[nodeKey(node)]?.reads?.(node.data.config || {});
    if (!key) continue;
    const producer = producers.get(key);
    if (!producer) errors.push(`"${nodeLabel(node)}" reads "${key}", which no step in this workflow answers`);
    else if (!ancestors(node.id).has(producer.id)) errors.push(`"${nodeLabel(node)}" reads "${key}" but does not come after "${nodeLabel(producer)}"`);
  }
  validateGates(graph, producers, ancestors, errors);
}

/**
 * A step that acts on an AI step's proposals (def.gated(config) → the AI
 * step's answer name) runs only behind a person's approval: every path from
 * the trigger to it must pass the approved (true) output of an enabled User
 * Approval step, without continueOnError, that comes after that AI step.
 * Checked by cutting those outputs and looking for any path still left.
 */
function validateGates(graph, producers, ancestors, errors) {
  for (const node of graph.nodes.filter(isEnabled)) {
    const key = NODES[nodeKey(node)]?.gated?.(node.data.config || {});
    if (!key || !producers.has(key) || !graph.trigger) continue;
    const producer = producers.get(key);
    const gates = new Set(graph.nodes
      .filter((n) => isEnabled(n) && nodeKey(n) === 'condition:user-approval' && !n.data.config?.continueOnError
        && ancestors(n.id).has(producer.id))
      .map((n) => n.id));
    const open = graph.edges.filter((e) => !(gates.has(e.source) && (e.sourceHandle || 'true') === 'true'));
    const reached = new Set([graph.trigger.id]);
    const queue = [graph.trigger.id];
    while (queue.length) {
      const id = queue.shift();
      for (const e of open) {
        if (e.source === id && !reached.has(e.target)) {
          reached.add(e.target);
          queue.push(e.target);
        }
      }
    }
    if (reached.has(node.id)) {
      errors.push(`"${nodeLabel(node)}" must come after the approved output of a User Approval step that follows "${nodeLabel(producer)}", on every path`);
    }
  }
}

/**
 * Check a graph can run. Returns { graph, errors, triggerType, needsDevice }.
 * Disabled nodes are not checked: they pass through without running.
 */
function validate(elements) {
  const graph = parseGraph(elements);
  const errors = [...graph.errors];
  const triggerType = graph.trigger ? subtypeOf(graph.trigger) : null;
  let needsDevice = false;

  for (const node of graph.nodes.filter(isEnabled)) {
    const label = nodeLabel(node);
    if (!subtypeOf(node)) {
      errors.push(`"${label}" has no ${node.type} type chosen`);
      continue;
    }
    const def = NODES[nodeKey(node)];
    if (!def) {
      errors.push(`"${label}" (${node.type} ${subtypeOf(node)}) can't run yet`);
      continue;
    }
    if (def.needsAlert && triggerType !== 'alert') errors.push(`"${label}" needs an Alert trigger`);
    if (def.needsDevice) needsDevice = true;
    for (const message of def.validate(node.data.config || {})) errors.push(`"${label}": ${message}`);
  }
  if (!errors.length) validateOutputs(graph, errors);
  return { graph, errors, triggerType, needsDevice };
}

/**
 * An approver always sees what they allow: the question of an approval that
 * has Carry Out Proposals steps after it lists the actions those would run.
 */
function questionFor(graph, node, message, ctx) {
  const ancestors = ancestorsOf(graph);
  const behind = graph.nodes.filter((n) => isEnabled(n) && NODES[nodeKey(n)]?.gated && ancestors(n.id).has(node.id));
  const answered = behind.filter((n) => ctx.steps[NODES[nodeKey(n)].gated(n.data.config || {})]);
  if (!answered.length) return message;
  const { selected, withProposals } = require('../ai/actions');
  return withProposals(message, answered.flatMap((n) => selected(ctx.steps[NODES[nodeKey(n)].gated(n.data.config || {})], n.data.config || {})));
}

function outgoing(graph, node) {
  return graph.edges.filter((e) => e.source === node.id);
}

/** A connection's key in a paused run's state (the builder gives each an id). */
const edgeKey = (e) => e.id || `${e.source}>${e.target}:${e.sourceHandle || ''}`;

/** The run's status from its step results. */
function statusOf(results) {
  if (results.some((r) => r.status === 'cancelled')) return 'cancelled';
  if (results.some((r) => r.status === 'waiting')) return 'waiting';
  if (results.some((r) => r.status === 'failed')) return 'failed';
  return 'success';
}

/**
 * @param {{ id, name, elements }} automation
 * @param {{ device?, alert?, configChange?, executionId?, shouldStop?: () => Promise<boolean> }} context
 * @param {{ resume?: { steps, taken, results }, decisions?: Object<nodeId, Object> }} [options]
 *   resume: a waiting run's `state`; decisions: per approval step, its
 *   decision ({ decision: approved|rejected|expired, by, at, note })
 * @returns {Promise<{ status: 'success'|'failed'|'cancelled'|'waiting', results: Array, state?, waiting? }>}
 */
async function run(automation, context = {}, { resume, decisions = {} } = {}) {
  const { graph, errors } = validate(automation.elements);
  if (errors.length) throw new Error(`The workflow can't run: ${errors.join('; ')}`);

  const ctx = { ...context, automation: { id: automation.id, name: automation.name }, steps: { ...(resume?.steps || {}) }, decisions };
  const takenIds = new Set(resume?.taken || []); // edge ids whose target may run
  const taken = { has: (e) => takenIds.has(edgeKey(e)), add: (e) => takenIds.add(edgeKey(e)) };
  const earlier = new Map((resume?.results || []).filter((r) => FINISHED.has(r.status)).map((r) => [r.nodeId, r]));
  const results = [];
  const waiting = [];
  let cancelled = false;

  for (const node of graph.order) {
    const base = { nodeId: node.id, label: nodeLabel(node), type: nodeKey(node) };
    if (earlier.has(node.id)) {
      results.push(earlier.get(node.id));
      continue;
    }
    const reached = node === graph.trigger || graph.edges.some((e) => e.target === node.id && taken.has(e));
    if (!reached) {
      results.push({ ...base, status: 'skipped' });
      continue;
    }
    if (!cancelled && node !== graph.trigger && ctx.shouldStop) cancelled = await ctx.shouldStop();
    if (cancelled) {
      results.push({ ...base, status: 'cancelled' });
      continue;
    }
    const out = outgoing(graph, node);
    if (!isEnabled(node)) {
      out.forEach((e) => taken.add(e));
      results.push({ ...base, status: 'disabled' });
      continue;
    }

    const def = NODES[nodeKey(node)];
    const config = node.data.config || {};
    try {
      if (def.needsDevice && !ctx.device) throw new Error('This step needs a device, and the run has none');
      const result = await def.run(ctx, config, { nodeId: node.id });
      if (node.type === 'condition') {
        const branch = result ? 'true' : 'false';
        // An unlabelled connection out of a condition counts as its 'true' output.
        out.filter((e) => (e.sourceHandle || 'true') === branch).forEach((e) => taken.add(e));
        const detail = def.detail?.(ctx, config, { nodeId: node.id });
        results.push({ ...base, status: 'ok', result: branch, ...(detail ? { detail } : {}) });
      } else {
        out.forEach((e) => taken.add(e));
        results.push({ ...base, status: 'ok', result });
        const key = def.output?.(config);
        if (key) ctx.steps[key] = def.exposes ? def.exposes(result) : result;
      }
    } catch (error) {
      if (error instanceof StepHeld) {
        results.push({ ...base, status: 'held', reason: error.message });
        continue;
      }
      if (error instanceof StepWaiting) {
        const message = questionFor(graph, node, error.request.message, ctx);
        results.push({ ...base, status: 'waiting', reason: message });
        waiting.push({ nodeId: node.id, label: base.label, ...error.request, message });
        continue;
      }
      // Cancelling a run aborts an AI step's call: cut off, not failed.
      cancelled = Boolean(await ctx.shouldStop?.().catch(() => false));
      if (cancelled) {
        results.push({ ...base, status: 'cancelled', reason: error.message });
        continue;
      }
      results.push({ ...base, status: 'failed', error: error.message });
      if (config.continueOnError) out.forEach((e) => taken.add(e));
    }
  }

  const status = statusOf(results);
  if (status !== 'waiting') return { status, results };
  return { status, results, waiting, state: { steps: ctx.steps, taken: [...takenIds], results } };
}

module.exports = { validate, run };
