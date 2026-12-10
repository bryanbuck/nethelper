/**
 * Blast radius over the Network Map graph (topology/graph.js): which nodes
 * lose every collected link path to the anchors when a device, or one of its
 * ports, goes away. Pure: no database access.
 *
 * The anchors are where "connected" is measured from: the caller's choice,
 * else every gateway on the map, else (no gateway, e.g. the gateway is the
 * device that fails) the largest piece left. Only nodes with at least one
 * link take part: a device with no collected links says nothing about
 * dependency, so it is never reported as cut off.
 *
 * This is the collected LLDP/CDP/cloud topology, not the forwarding path: a
 * redundant link the collection didn't see, or a routed path around the
 * failure, makes the real answer smaller.
 */
const { normalizePortName } = require('../../topology/neighbor');

function adjacency(edges) {
  const adj = new Map();
  const add = (a, b) => {
    if (!adj.has(a)) adj.set(a, new Set());
    adj.get(a).add(b);
  };
  for (const e of edges) {
    add(e.source, e.target);
    add(e.target, e.source);
  }
  return adj;
}

function reach(adj, starts, removed) {
  const seen = new Set();
  const queue = starts.filter((s) => s !== removed && adj.has(s));
  for (const s of queue) seen.add(s);
  while (queue.length) {
    const node = queue.shift();
    for (const next of adj.get(node) || []) {
      if (next === removed || seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

/** Linked nodes in pieces (connected components), largest first. */
function components(adj, removed) {
  const left = new Set([...adj.keys()].filter((n) => n !== removed));
  const pieces = [];
  for (const start of left) {
    if (pieces.some((p) => p.has(start))) continue;
    pieces.push(reach(adj, [start], removed));
  }
  return pieces.sort((a, b) => b.size - a.size);
}

/**
 * @param {{nodes: Array<{id, kind, data}>, edges: Array<{source, target, sourcePort, targetPort}>}} graph
 * @param {Object} failure
 * @param {string} failure.nodeId   e.g. 'device:<id>'
 * @param {string} [failure.port]   only this port's links fail, not the device
 * @param {string[]} [failure.anchors] node ids to measure from
 * @returns {{ linked: boolean, removedLinks: number, basis: string, anchors: string[], cutOff: string[] }}
 */
function blastRadius(graph, { nodeId, port = null, anchors = null }) {
  let edges = graph.edges;
  let removedNode = null;
  let removedLinks;
  const linkedBefore = graph.edges.some((e) => e.source === nodeId || e.target === nodeId);
  if (port) {
    const key = normalizePortName(port);
    const failing = (e) => (e.source === nodeId && normalizePortName(e.sourcePort) === key)
      || (e.target === nodeId && normalizePortName(e.targetPort) === key);
    removedLinks = graph.edges.filter(failing).length;
    edges = graph.edges.filter((e) => !failing(e));
  } else {
    removedNode = nodeId;
    removedLinks = graph.edges.filter((e) => e.source === nodeId || e.target === nodeId).length;
  }

  const before = adjacency(graph.edges);
  const after = adjacency(edges);
  let basis = 'anchor';
  let from = (anchors || []).filter((a) => a !== removedNode && before.has(a));
  if (!anchors) {
    basis = 'gateways';
    from = graph.nodes
      .filter((n) => n.kind === 'device' && n.data?.type === 'gateway' && n.id !== removedNode && before.has(n.id))
      .map((n) => n.id);
  }
  if (!from.length) {
    basis = 'largest-piece';
    const [largest] = components(after, removedNode);
    from = largest ? [largest.values().next().value] : [];
  }

  const reached = reach(after, from, removedNode);
  // A node the failure leaves with no links at all is still in `before`.
  const cutOff = [...before.keys()].filter((n) => n !== removedNode && !reached.has(n));
  return {
    linked: linkedBefore, removedLinks, basis, anchors: basis === 'largest-piece' ? [] : from, cutOff,
  };
}

module.exports = { blastRadius };
