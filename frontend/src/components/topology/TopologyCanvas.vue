<template>
  <div class="topology-canvas">
    <VueFlow
      :id="flowId"
      :nodes="flowNodes"
      :edges="flowEdges"
      :node-types="nodeTypes"
      :edge-types="edgeTypes"
      :nodes-connectable="false"
      :edges-updatable="false"
      :nodes-draggable="draggable"
      :min-zoom="0.1"
      :max-zoom="2"
      :default-edge-options="{ type: 'default' }"
      class="vue-flow-container"
      :class="{ 'vlan-overlay': vlan !== null, 'vxlan-overlay': vxlan, 'zoomed-out': zoomedOut }"
      @node-click="({ node }) => emit('node-click', node)"
      @edge-click="({ edge }) => emit('edge-click', edge.data)"
      @pane-click="emit('pane-click')"
      @node-drag-stop="onDragStop"
      @nodes-initialized="onInitialized"
    >
      <Background :pattern-color="canvasColors.pattern" :gap="16" />
      <Controls position="bottom-left" :show-interactive="false" />
      <!-- Not on phones: it would cover a third of the map -->
      <MiniMap
        v-if="minimap && !$vuetify.display.xs"
        position="bottom-right"
        pannable
        zoomable
        :node-color="minimapColor"
        :mask-color="canvasColors.minimapMask"
      />
    </VueFlow>
  </div>
</template>

<script setup>
/**
 * The Network Map canvas: renders the topology graph with vue-flow. Layout
 * comes from utils/topologyLayout.js (dagre + saved positions). Nodes can be
 * dragged when `draggable`; `moved` reports every node's position after a
 * drag so the view can offer "Save layout".
 *
 * VLAN overlay: with `vlan` set, edges are styled by whether they pass it
 * (models/topology-vlans.js) and nodes by `vlanRoles`; `showMismatches`
 * marks every link with a pruned VLAN or a native mismatch.
 *
 * VXLAN overlay: with `vxlan` on, the graph's tunnels (all, or those carrying
 * `vni`) are drawn as extra edges between the nodes' side handles, styled by
 * status (models/topology-vxlan.js); cabled links fade, and nodes are styled
 * by `vxlanRoles`. Tunnel-only nodes (another site's VTEP) appear only then.
 *
 * View settings (models/topology-view.js): `cards` (how much a device card
 * says), `portLabels`, `minimap`, and `dimOnline`, which fades online devices.
 * With port labels off a link still says what is wrong with it.
 *
 * Beyond the gateways (`graph.beyond`, models/topology-beyond.js): the Internet
 * and other clouds in a row above the map, a line solid when its uplink was read
 * or drawn by hand, dashed when worked out from a default route. A default
 * route's next hop that is nowhere on the map is a box between the two. An overlay
 * fades them: clouds carry no VLAN.
 *
 * Spanning tree (models/topology-stp.js): a link STP blocks for the view (no
 * VLAN: blocked for every VLAN; with the VLAN overlay: for that VLAN) is drawn
 * dashed and faded and labelled "STP blocked"; with no VLAN picked, a link
 * blocked for some VLANs only names them in its label. Not with VXLAN on.
 */
import { ref, computed, watch, markRaw, nextTick } from 'vue'
import { VueFlow, useVueFlow } from '@vue-flow/core'
import { Background } from '@vue-flow/background'
import { Controls } from '@vue-flow/controls'
import { MiniMap } from '@vue-flow/minimap'
import { useTheme } from 'vuetify'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/core/dist/theme-default.css'
import '@vue-flow/controls/dist/style.css'
import '@vue-flow/minimap/dist/style.css'
import DeviceNode from './nodes/DeviceNode.vue'
import GhostNode from './nodes/GhostNode.vue'
import SubnetGroupNode from './nodes/SubnetGroupNode.vue'
import CloudNode from './nodes/CloudNode.vue'
import HopNode from './nodes/HopNode.vue'
import BeyondEdge from './edges/BeyondEdge.vue'
import { DeviceStatusInfo, effectiveStatus } from '@/models/Device'
import { layoutTopology, placeClouds } from '@/utils/topologyLayout'
import { edgeVlanStatus, edgeMismatch, vlanEdgeAt, vlanEdgeKind, isManagementVlan } from '@/models/topology-vlans'
import { visibleTunnels, tunnelStatusFor, tunnelLabel } from '@/models/topology-vxlan'
import { edgeStpState, stpEdgeLabel } from '@/models/topology-stp'
import { beyondLabel, beyondShifts } from '@/models/topology-beyond'

const props = defineProps({
  graph: { type: Object, required: true },
  savedPositions: { type: Object, default: () => ({}) },
  draggable: { type: Boolean, default: false },
  selectedId: { type: String, default: null },
  vlan: { type: Number, default: null },
  vlanRoles: { type: Map, default: () => new Map() },
  showMismatches: { type: Boolean, default: false },
  vxlan: { type: Boolean, default: false },
  vni: { type: Number, default: null },
  vxlanRoles: { type: Map, default: () => new Map() },
  cards: { type: String, default: 'standard' },
  portLabels: { type: Boolean, default: true },
  minimap: { type: Boolean, default: true },
  dimOnline: { type: Boolean, default: false }
})

const emit = defineEmits(['node-click', 'edge-click', 'pane-click', 'moved'])

const flowId = 'network-map'
const { fitView, setCenter, findNode, viewport } = useVueFlow(flowId)
// Far out, the status stripe widens so it can still be seen.
const zoomedOut = computed(() => viewport.value.zoom < 0.55)
const theme = useTheme()

const nodeTypes = {
  device: markRaw(DeviceNode),
  ghost: markRaw(GhostNode),
  subnet: markRaw(SubnetGroupNode),
  cloud: markRaw(CloudNode),
  hop: markRaw(HopNode)
}
const edgeTypes = { beyond: markRaw(BeyondEdge) }

// vue-flow writes these into SVG attributes, where CSS variables don't resolve.
const canvasColors = computed(() => theme.current.value.dark
  ? { pattern: '#3a3f47', minimapMask: 'rgba(0, 0, 0, 0.55)', ghost: '#9e9e9e', subnet: '#616161' }
  : { pattern: '#e2e8f0', minimapMask: 'rgba(240, 240, 240, 0.6)', ghost: '#bdbdbd', subnet: '#9e9e9e' })

// Devices in their status color, everything else grey.
const minimapColor = (node) => (node.type === 'device'
  ? theme.current.value.colors[DeviceStatusInfo[effectiveStatus(node.data)]?.color]
  : canvasColors.value[node.type]) || canvasColors.value.ghost

// Positions live here so status patches (node data changes) don't reset a
// drag. They are recomputed only when the set of nodes or the saved layout
// changes, or on relayout().
const positions = ref({})
const clouds = computed(() => props.graph.beyond?.nodes || [])
const nodeIdsKey = computed(() => [...props.graph.nodes, ...clouds.value].map((n) => n.id).sort().join('|'))

function computePositions(force = false) {
  const placed = layoutTopology(props.graph.nodes, props.graph.edges, props.savedPositions, { force })
  positions.value = { ...placed, ...placeClouds(props.graph.beyond, placed, force ? {} : props.savedPositions) }
}

watch([nodeIdsKey, () => props.savedPositions], () => computePositions(), { immediate: true })

function nodeOverlay(n) {
  if (props.vxlan) {
    const role = props.vxlanRoles.get(n.id) || 'absent'
    return { data: { ...n.data, vxlanRole: role }, class: `vxlan-role-${role}` }
  }
  if (props.vlan !== null) {
    const role = props.vlanRoles.get(n.id) || 'unknown'
    // Past the switch: its edge ports and clients on the VLAN, or 'transit'.
    const carries = ['routes', 'island', 'carries'].includes(role)
    const edgeKind = carries ? vlanEdgeKind(n, props.vlan) : null
    const vlanEdge = edgeKind === 'hosts' ? vlanEdgeAt(n, props.vlan) : null
    return {
      data: { ...n.data, vlanRole: role, vlanEdge, vlanEdgeKind: edgeKind, vlanManaged: carries && isManagementVlan(n, props.vlan) },
      class: `vlan-role-${role}${edgeKind ? ` vlan-edge-${edgeKind}` : ''}`
    }
  }
  return { data: n.data, class: '' }
}

function cardData(n, data) {
  if (n.kind !== 'device') return data
  return { ...data, cards: props.cards, dimmed: props.dimOnline && effectiveStatus(n.data) === 'online' }
}

const cloudNodes = computed(() => clouds.value.map((n) => ({
  id: n.id,
  type: n.kind,
  position: positions.value[n.id] || { x: 0, y: 0 },
  data: n.data,
  selected: n.id === props.selectedId
})))

const flowNodes = computed(() => [...cloudNodes.value, ...props.graph.nodes
  .filter((n) => props.vxlan || !n.data.tunnelOnly)
  .map((n) => {
    const overlay = nodeOverlay(n)
    return {
      id: n.id,
      type: n.kind,
      position: positions.value[n.id] || { x: 0, y: 0 },
      class: overlay.class,
      data: cardData(n, overlay.data),
      selected: n.id === props.selectedId
    }
  })])

const nodesById = computed(() => new Map(props.graph.nodes.map((n) => [n.id, n])))

const cabledEdges = computed(() => props.graph.edges.map((e) => {
  const toGhost = e.source.startsWith('ghost:') || e.target.startsWith('ghost:')
  const status = props.vlan === null ? null : edgeVlanStatus(e, props.vlan, nodesById.value)
  const mismatch = props.vlan === null && props.showMismatches && edgeMismatch(e)
  const ports = [e.sourcePort, e.targetPort].filter(Boolean).join(' ↔ ')
  // Spanning tree: a link blocked in this view, or (no VLAN picked) for some VLANs.
  const stp = props.vxlan || status === 'absent' ? null : edgeStpState(e, props.vlan)
  const named = props.portLabels ? ports : ''
  const text = [status === 'pruned' || mismatch ? `⚠ ${named}`.trim() : named, stpEdgeLabel(stp, e)].filter(Boolean).join(' · ')
  return {
    id: e.id,
    source: e.source,
    target: e.target,
    label: text,
    labelBgPadding: [4, 2],
    labelBgBorderRadius: 4,
    class: {
      'topo-edge-ghost': toGhost && !status,
      'topo-edge-oneway': !e.bidirectional && !toGhost && !status,
      [`topo-edge-vlan-${status}`]: !!status,
      'topo-edge-mismatch': !!mismatch,
      'topo-edge-faded': props.vxlan || (props.vlan === null && props.showMismatches && !mismatch),
      [`topo-edge-stp-${stp}`]: !!stp
    },
    data: e
  }
}))

const tunnelEdges = computed(() => {
  if (!props.vxlan) return []
  return visibleTunnels(props.graph.vxlan?.tunnels, props.vni).map((t) => {
    const status = tunnelStatusFor(t, props.vni)
    return {
      id: t.id,
      source: t.source,
      target: t.target,
      sourceHandle: 'tunnel-out',
      targetHandle: 'tunnel-in',
      type: 'default',
      label: status === 'carried' ? tunnelLabel(t, props.vni) : `⚠ ${tunnelLabel(t, props.vni)}`,
      labelBgPadding: [4, 2],
      labelBgBorderRadius: 4,
      class: `topo-tunnel topo-tunnel-${status}`,
      data: { ...t, tunnel: true }
    }
  })
})

const beyondOffsets = computed(() => beyondShifts(props.graph.beyond?.edges))
const beyondEdges = computed(() => (props.graph.beyond?.edges || []).map((e) => ({
  id: e.id,
  type: 'beyond',
  source: e.source,
  target: e.target,
  label: props.portLabels || e.up === false ? beyondLabel(e) : '',
  labelBgPadding: [4, 2],
  labelBgBorderRadius: 4,
  class: {
    'topo-beyond': true,
    'topo-beyond-route': e.how === 'route',
    'topo-beyond-down': e.up === false,
    'topo-edge-faded': props.vxlan || props.vlan !== null || props.showMismatches
  },
  data: { ...e, beyond: true, ...beyondOffsets.value.get(e.id) }
})))

const flowEdges = computed(() => [...cabledEdges.value, ...tunnelEdges.value, ...beyondEdges.value])

function onDragStop({ nodes }) {
  for (const n of nodes) positions.value[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) }
  emit('moved', { ...positions.value })
}

let fittedOnce = false
function onInitialized() {
  if (fittedOnce) return
  fittedOnce = true
  fitView({ padding: 0.15 })
}

/** Throw away positions (saved or dragged) and lay out from scratch. */
async function relayout() {
  computePositions(true)
  emit('moved', { ...positions.value })
  await nextTick()
  fitView({ padding: 0.15 })
}

function focusNode(id) {
  const node = findNode(id)
  if (!node) return
  const { x, y } = node.position
  setCenter(x + (node.dimensions?.width || 200) / 2, y + (node.dimensions?.height || 70) / 2, { zoom: 1.2, duration: 400 })
}

defineExpose({ relayout, focusNode, fit: () => fitView({ padding: 0.15 }) })
</script>

<style scoped>
.topology-canvas {
  width: 100%;
  height: 100%;
  position: relative;
}

.vue-flow-container {
  background-color: rgb(var(--v-theme-background));

  /* vue-flow's theme-default.css colors, pointed at the Vuetify theme. */
  --vf-node-bg: rgb(var(--v-theme-surface));
  --vf-node-text: rgba(var(--v-theme-on-surface), var(--v-high-emphasis-opacity));
  --vf-connection-path: rgba(var(--v-theme-on-surface), 0.4);
  --vf-handle: rgba(var(--v-theme-on-surface), 0.6);
}

/* Custom nodes draw their own card; drop vue-flow's default chrome. */
:deep(.vue-flow__node-device),
:deep(.vue-flow__node-ghost),
:deep(.vue-flow__node-subnet),
:deep(.vue-flow__node-cloud),
:deep(.vue-flow__node-hop) {
  padding: 0;
  border: none;
  background: transparent;
  box-shadow: none;
}

:deep(.topo-node) {
  background: rgb(var(--v-theme-surface));
  color: rgba(var(--v-theme-on-surface), var(--v-high-emphasis-opacity));
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  border-radius: 8px;
  padding: 8px 10px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
  cursor: pointer;
}

:deep(.topo-device) {
  position: relative;
  width: 220px;
  padding-left: 18px;
  overflow: hidden;
}

/* Device status. The card's border belongs to the overlays and selection. */
:deep(.topo-device) { --topo-status: 158, 158, 158; }
:deep(.topo-device.status-online) { --topo-status: var(--v-theme-success); }
:deep(.topo-device.status-offline) { --topo-status: var(--v-theme-error); }
:deep(.topo-device.status-warning) { --topo-status: var(--v-theme-warning); }
:deep(.topo-device.status-maintenance) { --topo-status: var(--v-theme-info); }

:deep(.topo-status) {
  position: absolute;
  inset: 0 auto 0 0;
  width: 7px;
  background: rgb(var(--topo-status));
}

.zoomed-out :deep(.topo-status) {
  width: 14px;
}

/* Over the surface color, so links don't show through the tint. */
:deep(.topo-device.status-offline),
:deep(.topo-device.status-warning),
:deep(.topo-device.status-maintenance) {
  background: linear-gradient(rgba(var(--topo-status), 0.16), rgba(var(--topo-status), 0.16)), rgb(var(--v-theme-surface));
}

:deep(.topo-status-text) { color: rgba(var(--v-theme-on-surface), var(--v-high-emphasis-opacity)); }
:deep(.topo-ghost),
:deep(.topo-subnet) { width: 200px; }

:deep(.topo-cloud) {
  width: 180px;
  border-radius: 28px;
  padding-inline: 16px;
}

:deep(.topo-ghost) {
  border-style: dashed;
  background: rgba(var(--v-theme-surface), 0.7);
}

:deep(.topo-subnet) {
  border-style: dotted;
  background: rgba(var(--v-theme-on-surface), 0.04);
}

:deep(.topo-node.selected) {
  border-color: rgb(var(--v-theme-primary-text));
  box-shadow: 0 0 0 2px rgba(var(--v-theme-primary), 0.35);
}

/* Fade what a card says, never its status stripe or tint. */
:deep(.topo-node.out-of-scope > :not(.topo-status, .topo-handle)) {
  opacity: 0.6;
}

:deep(.vlan-role-absent .topo-node > :not(.topo-status, .topo-handle)),
:deep(.vlan-role-unknown .topo-node > :not(.topo-status, .topo-handle)),
:deep(.vxlan-role-absent .topo-node > :not(.topo-status, .topo-handle)),
:deep(.vxlan-role-unknown .topo-node > :not(.topo-status, .topo-handle)) {
  opacity: 0.35;
}

:deep(.vlan-role-absent .topo-node),
:deep(.vlan-role-unknown .topo-node),
:deep(.vxlan-role-absent .topo-node),
:deep(.vxlan-role-unknown .topo-node) {
  box-shadow: none;
}

/* "Fade devices that are online" fades the whole card. */
:deep(.topo-device.dimmed) {
  opacity: 0.35;
}

:deep(.vlan-role-carries .topo-node),
:deep(.vlan-role-routes .topo-node) {
  border-color: rgb(var(--v-theme-primary-text));
}

:deep(.vlan-edge-transit .topo-node) {
  border-style: dashed;
}

:deep(.vlan-role-island .topo-node) {
  border: 2px dashed rgb(var(--v-theme-warning));
}

:deep(.vxlan-role-vtep .topo-node) {
  border-color: rgb(var(--v-theme-primary-text));
}

:deep(.vxlan-role-isolated .topo-node) {
  border: 2px dashed rgb(var(--v-theme-warning));
}

:deep(.topo-title) {
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.2;
}

:deep(.topo-sub),
:deep(.topo-meta) {
  font-size: 0.75rem;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}

:deep(.topo-edge) {
  font-size: 0.75rem;
  line-height: 1.3;
}

:deep(.topo-handle) {
  opacity: 0;
  pointer-events: none;
}

:deep(.vue-flow__edge-path) {
  stroke: rgba(var(--v-theme-on-surface), 0.45);
  stroke-width: 1.5;
}

:deep(.topo-edge-ghost .vue-flow__edge-path) {
  stroke-dasharray: 6 4;
}

:deep(.topo-edge-oneway .vue-flow__edge-path) {
  stroke-dasharray: 2 3;
}

:deep(.topo-edge-vlan-carried .vue-flow__edge-path) {
  stroke: rgb(var(--v-theme-primary));
  stroke-width: 3;
}

:deep(.topo-edge-vlan-pruned .vue-flow__edge-path),
:deep(.topo-edge-mismatch .vue-flow__edge-path) {
  stroke: rgb(var(--v-theme-warning));
  stroke-width: 3;
  stroke-dasharray: 8 5;
}

:deep(.topo-edge-vlan-unknown .vue-flow__edge-path) {
  stroke-dasharray: 2 4;
}

:deep(.topo-edge-vlan-absent),
:deep(.topo-edge-vlan-unknown),
:deep(.topo-edge-faded) {
  opacity: 0.3;
}

:deep(.topo-edge-vlan-pruned .vue-flow__edge-text),
:deep(.topo-edge-mismatch .vue-flow__edge-text) {
  fill: rgb(var(--v-theme-warning));
  font-weight: 600;
}

:deep(.topo-edge-stp-blocked .vue-flow__edge-path) {
  stroke: rgba(var(--v-theme-on-surface), 0.45);
  stroke-width: 2;
  stroke-dasharray: 3 5;
}

:deep(.topo-edge-stp-blocked:not(.topo-edge-faded)) {
  opacity: 0.6;
}

:deep(.topo-edge-stp-blocked .vue-flow__edge-text),
:deep(.topo-edge-stp-partial .vue-flow__edge-text) {
  fill: rgb(var(--v-theme-warning-text));
  font-weight: 600;
}

:deep(.topo-beyond-route .vue-flow__edge-path) {
  stroke-dasharray: 6 5;
}

:deep(.topo-beyond-down .vue-flow__edge-path) {
  stroke: rgb(var(--v-theme-error));
  stroke-width: 2;
}

:deep(.topo-beyond-down .vue-flow__edge-text) {
  fill: rgb(var(--v-theme-error));
  font-weight: 600;
}

:deep(.topo-tunnel .vue-flow__edge-path) {
  stroke: rgb(var(--v-theme-primary));
  stroke-width: 2.5;
  stroke-dasharray: 10 4 2 4;
}

:deep(.topo-tunnel-one-sided .vue-flow__edge-path) {
  stroke: rgb(var(--v-theme-warning));
}

:deep(.topo-tunnel-down .vue-flow__edge-path) {
  stroke: rgb(var(--v-theme-error));
}

:deep(.topo-tunnel-unknown .vue-flow__edge-path) {
  stroke: rgba(var(--v-theme-on-surface), 0.45);
  stroke-dasharray: 2 4;
}

:deep(.topo-tunnel-one-sided .vue-flow__edge-text) {
  fill: rgb(var(--v-theme-warning-text));
  font-weight: 600;
}

:deep(.topo-tunnel-down .vue-flow__edge-text) {
  fill: rgb(var(--v-theme-error));
  font-weight: 600;
}

:deep(.vue-flow__edge-textbg) {
  fill: rgb(var(--v-theme-surface));
}

:deep(.vue-flow__edge-text) {
  fill: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
  font-size: 10px;
}

:deep(.vue-flow__controls) {
  box-shadow: 0 4px 8px rgba(0, 0, 0, 0.1);
}

:deep(.vue-flow__minimap) {
  box-shadow: 0 4px 8px rgba(0, 0, 0, 0.1);
  background-color: rgb(var(--v-theme-surface));
}

:deep(.vue-flow__controls-button) {
  background: rgb(var(--v-theme-surface));
  color: rgba(var(--v-theme-on-surface), var(--v-high-emphasis-opacity));
  fill: currentColor;
  border: none;
  border-bottom: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
}

:deep(.vue-flow__controls-button:hover) {
  background: rgba(var(--v-theme-on-surface), 0.08);
}
</style>
