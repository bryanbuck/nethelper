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
 */

const { parseGraph, nodeKey, subtypeOf, isEnabled, nodeLabel } = require('./graph');
const { NODES } = require('./nodes');
const { StepHeld } = require('./errors');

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

function outgoing(graph, node) {
  return graph.edges.filter((e) => e.source === node.id);
}

/**
 * @param {{ id, name, elements }} automation
 * @param {{ device?, alert?, configChange?, executionId?, shouldStop?: () => Promise<boolean> }} context
 * @returns {Promise<{ status: 'success'|'failed'|'cancelled', results: Array }>}
 */
async function run(automation, context = {}) {
  const { graph, errors } = validate(automation.elements);
  if (errors.length) throw new Error(`The workflow can't run: ${errors.join('; ')}`);

  const ctx = { ...context, automation: { id: automation.id, name: automation.name }, steps: {} };
  const taken = new Set(); // edge ids whose target may run
  const results = [];
  let failed = false;
  let cancelled = false;

  for (const node of graph.order) {
    const base = { nodeId: node.id, label: nodeLabel(node), type: nodeKey(node) };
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
        results.push({ ...base, status: 'ok', result: branch });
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
      failed = true;
      results.push({ ...base, status: 'failed', error: error.message });
      if (config.continueOnError) out.forEach((e) => taken.add(e));
    }
  }

  return { status: cancelled ? 'cancelled' : failed ? 'failed' : 'success', results };
}

module.exports = { validate, run };
