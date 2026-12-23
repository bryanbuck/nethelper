<template>
  <div class="topology-canvas-3d">
    <div v-if="unsupported" class="map3d-unsupported">
      <v-alert type="info" variant="tonal" max-width="560">
        The 3D view needs WebGL, which this browser didn't provide. Remote desktops
        and virtual machines often turn it off.
        <template #append>
          <v-btn variant="text" @click="emit('leave')">Back to 2D</v-btn>
        </template>
      </v-alert>
    </div>
    <div v-show="!unsupported" ref="host" class="map3d-host" />
    <div v-if="!unsupported" class="map3d-controls">
      <v-btn icon="mdi-fit-to-screen-outline" size="small" variant="flat" title="Fit to view" aria-label="Fit to view" @click="fit()" />
      <v-btn icon="mdi-axis-arrow" size="small" variant="flat" title="Top-down view" aria-label="Top-down view" @click="topView()" />
    </div>
  </div>
</template>

<script setup>
/**
 * The 3D view of the Network Map (three.js, loaded only when the 3D
 * toggle is on). It draws the plain-data plan from utils/topology3d.js:
 * devices on a floor laid out like the 2D map, a plane per VLAN layer above it
 * (pads, spans, routed markers, VXLAN extensions), and with the VXLAN layer a
 * plane on top with each VTEP's ring and the tunnels as arcs. It takes the
 * same props and emits the same events as TopologyCanvas.vue, so the view's
 * details panel works unchanged; positions are never saved from here.
 *
 * The ride (`ride` = tracePath()'s result, `rideIndex` = the stop to be at)
 * moves a marker along the hops: animated to the next stop, a jump otherwise
 * or with reduced motion. `ride-arrived` reports each stop reached.
 *
 * A link spanning tree blocks (the plan's `stp`/`blocked`) is a dashed rod
 * in the plain link color; every blocked end gets a warning-colored collar
 * around the line (`stops`), also on a link blocked for some VLANs only.
 *
 * Renders on demand (camera moves, data changes, the ride), never in an idle
 * loop. Labels are DOM (CSS2DRenderer), so they follow the theme's CSS.
 */
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useTheme } from 'vuetify'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { layoutTopology, placeClouds } from '@/utils/topologyLayout'
import { scenePlan, hopPoints, arcPoint, FLOOR_TOP } from '@/utils/topology3d'
import { DeviceStatusInfo, effectiveStatus } from '@/models/Device'
import { TunnelStatusInfo } from '@/models/topology-vxlan'
import { edgeCountText } from '@/models/topology-vlans'

const props = defineProps({
  graph: { type: Object, required: true },
  savedPositions: { type: Object, default: () => ({}) },
  selectedId: { type: String, default: null },
  vlan: { type: Number, default: null },
  vlans: { type: Array, default: () => [] },
  vlanRoles: { type: Map, default: () => new Map() },
  showMismatches: { type: Boolean, default: false },
  vxlan: { type: Boolean, default: false },
  vni: { type: Number, default: null },
  vxlanRoles: { type: Map, default: () => new Map() },
  ride: { type: Object, default: null },
  rideIndex: { type: Number, default: 0 },
  rideSpeed: { type: Number, default: 1 }
})

const emit = defineEmits(['node-click', 'edge-click', 'pane-click', 'leave', 'ride-arrived'])

const theme = useTheme()
const host = ref(null)
const unsupported = ref(false)
const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

// three.js objects live outside Vue's reactivity.
let renderer = null
let labelRenderer = null
let scene = null
let camera = null
let controls = null
let content = null // everything built from the plan; rebuilt as one
let rideGroup = null
let marker = null
let resizeObserver = null
let frame = 0
let pickables = []
let nodeMeshes = new Map() // node id -> { body, top }
let fitted = false
let rideAnim = null // { points, start, duration, index }
let cameraAnim = null

// --- the plan (pure; utils/topology3d.js) ---

const positions = computed(() => {
  const placed = layoutTopology(props.graph.nodes, props.graph.edges, props.savedPositions)
  return { ...placed, ...placeClouds(props.graph.beyond, placed, props.savedPositions) }
})
const plan = computed(() => scenePlan(props.graph, positions.value, {
  vlan: props.vlan,
  vlans: props.vlans,
  showMismatches: props.showMismatches,
  vxlan: props.vxlan,
  vni: props.vni,
  vlanRoles: props.vlanRoles,
  vxlanRoles: props.vxlanRoles
}))
const nodesById = computed(() => new Map([...props.graph.nodes, ...(props.graph.beyond?.nodes || [])].map((n) => [n.id, n])))

// --- colors (theme hex values; WebGL can't read CSS variables) ---

const colors = computed(() => theme.current.value.colors)
const dark = computed(() => theme.current.value.dark)
const GREY = '#9e9e9e'
// Lines are foreground: primary and warning use the theme's readable "-text"
// shades (CLAUDE.md, Themes), fills keep the plain color.
const FOREGROUND = { primary: 'primary-text', warning: 'warning-text' }
const themeColor = (name) => (name && colors.value[name]) || GREY
const lineColor = (name) => themeColor(FOREGROUND[name] && colors.value[FOREGROUND[name]] ? FOREGROUND[name] : name)

function statusColor(data) {
  return themeColor(DeviceStatusInfo[effectiveStatus(data)]?.color)
}

function linkColor(link) {
  if (link.status === 'carried') return lineColor('primary')
  if (link.status === 'pruned' || link.mismatch) return lineColor('warning')
  return dark.value ? '#8a93a0' : '#7d8794'
}

function linkOpacity(link) {
  if (link.faded) return 0.18
  if (link.status === 'absent') return 0.12
  if (link.status === 'unknown' || link.ghost) return 0.45
  return 0.9
}

// --- set-up ---

function webglAvailable() {
  try {
    const canvas = document.createElement('canvas')
    return !!(window.WebGL2RenderingContext && canvas.getContext('webgl2'))
  } catch {
    return false
  }
}

function init() {
  if (!webglAvailable()) {
    unsupported.value = true
    return
  }
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true })
  } catch {
    unsupported.value = true
    return
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  host.value.appendChild(renderer.domElement)

  labelRenderer = new CSS2DRenderer()
  labelRenderer.domElement.className = 'map3d-labels'
  host.value.appendChild(labelRenderer.domElement)

  scene = new THREE.Scene()
  camera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000)
  camera.position.set(0, 30, 40)

  controls = new OrbitControls(camera, renderer.domElement)
  controls.maxPolarAngle = Math.PI * 0.49 // never under the floor
  controls.screenSpacePanning = false
  controls.addEventListener('change', requestRender)

  scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.6))
  const sun = new THREE.DirectionalLight(0xffffff, 1.4)
  sun.position.set(20, 40, 25)
  scene.add(sun)

  rideGroup = new THREE.Group()
  scene.add(rideGroup)

  resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(host.value)
  resize()

  renderer.domElement.addEventListener('pointerdown', onPointerDown)
  renderer.domElement.addEventListener('pointerup', onPointerUp)
  renderer.domElement.addEventListener('pointermove', onPointerMove)

  build()
}

function resize() {
  if (!renderer || !host.value) return
  const { clientWidth: w, clientHeight: h } = host.value
  if (!w || !h) return
  renderer.setSize(w, h)
  labelRenderer.setSize(w, h)
  camera.aspect = w / h
  camera.updateProjectionMatrix()
  requestRender()
}

// --- drawing ---

function requestRender() {
  if (frame || !renderer) return
  frame = requestAnimationFrame(renderFrame)
}

function renderFrame(now) {
  frame = 0
  let again = false
  if (cameraAnim) again = stepCamera(now) || again
  if (rideAnim) again = stepRide(now) || again
  renderer.render(scene, camera)
  labelRenderer.render(scene, camera)
  if (again) requestRender()
}

function disposeTree(object) {
  object.traverse((o) => {
    o.geometry?.dispose()
    const materials = Array.isArray(o.material) ? o.material : o.material ? [o.material] : []
    for (const m of materials) {
      m.map?.dispose()
      m.dispose()
    }
    if (o.isCSS2DObject) o.element.remove()
  })
}

function clearGroup(group) {
  for (const child of [...group.children]) {
    disposeTree(child)
    group.remove(child)
  }
}

const v3 = (p) => new THREE.Vector3(p[0], p[1], p[2])

/** A cylinder from a to b (the usual way to draw a thick line in WebGL). */
function rod(a, b, radius, material) {
  const from = v3(a)
  const dir = v3(b).sub(from)
  const length = dir.length() || 0.001
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, radius > 0.2 ? 16 : 8, 1, true), material)
  mesh.position.copy(from).addScaledVector(dir, 0.5)
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize())
  return mesh
}

/** A rod in short pieces: a dashed line, for a link spanning tree blocks. */
function dashedRod(a, b, radius, material, dash = 0.45, gap = 0.3) {
  const group = new THREE.Group()
  const from = v3(a)
  const to = v3(b)
  const length = from.distanceTo(to) || 0.001
  const count = Math.max(1, Math.floor((length + gap) / (dash + gap)))
  const at = (t) => from.clone().lerp(to, Math.min(1, t)).toArray()
  for (let i = 0; i < count; i++) {
    const start = (i * (dash + gap)) / length
    group.add(rod(at(start), at(start + dash / length), radius, material))
  }
  return group
}

/**
 * The collar around a line where spanning tree blocks it: a ring with its
 * axis along the line, so it reads from the side and from above.
 */
function stpCollar(stop, material) {
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.12, 10, 28), material)
  ring.position.copy(v3(stop.at))
  // A torus lies in its XY plane (axis Z): turn Z onto the line.
  ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), v3(stop.toward).sub(v3(stop.at)).normalize())
  return ring
}

/** Adds a mesh, or every mesh of a group, to the scene as one pickable thing. */
function addPicked(object, pick) {
  object.traverse((o) => {
    if (!o.isMesh) return
    o.userData.pick = pick
    pickables.push(o)
  })
  content.add(object)
}

function label(text, sub, className) {
  const el = document.createElement('div')
  el.className = `map3d-label ${className || ''}`
  const title = document.createElement('div')
  title.className = 'map3d-label-title'
  title.textContent = text
  el.appendChild(title)
  if (sub) {
    const line = document.createElement('div')
    line.className = 'map3d-label-sub'
    line.textContent = sub
    el.appendChild(line)
  }
  return new CSS2DObject(el)
}

function build() {
  if (!scene) return
  if (content) {
    disposeTree(content)
    scene.remove(content)
  }
  content = new THREE.Group()
  scene.add(content)
  pickables = []
  nodeMeshes = new Map()
  scene.background = new THREE.Color(themeColor('background'))

  const p = plan.value
  const span = Math.max(p.bounds.maxX - p.bounds.minX, p.bounds.maxZ - p.bounds.minZ) + 8
  const centerX = (p.bounds.minX + p.bounds.maxX) / 2
  const centerZ = (p.bounds.minZ + p.bounds.maxZ) / 2

  const floor = new THREE.GridHelper(span, Math.round(span / 2), dark.value ? 0x3a3f47 : 0xcfd6df, dark.value ? 0x2a2e34 : 0xe3e8ee)
  floor.position.set(centerX, 0, centerZ)
  content.add(floor)

  // Labels are names only (the selected node adds its address); hosts that
  // aren't in the inventory are named only when picked, or on a small map.
  const fewNodes = p.nodes.length <= 25
  const chassis = () => new THREE.MeshStandardMaterial({ color: dark.value ? 0x3a4049 : 0x8d96a3, roughness: 0.6, metalness: 0.2 })

  for (const node of p.nodes) {
    const data = nodesById.value.get(node.id)?.data || {}
    const group = new THREE.Group()
    group.position.set(node.x, 0, node.z)
    let body
    const pick = { type: 'node', id: node.id }
    if (node.kind === 'device') {
      const isAp = data.type === 'access_point'
      const height = data.type === 'gateway' || data.type === 'controller' ? FLOOR_TOP * 1.4 : FLOOR_TOP
      body = isAp
        ? new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, height * 0.6, 24), chassis())
        : new THREE.Mesh(new THREE.BoxGeometry(4.2, height, 1.6), chassis())
      body.position.y = (isAp ? height * 0.6 : height) / 2
      const top = isAp
        ? new THREE.Mesh(new THREE.CylinderGeometry(1.12, 1.12, 0.08, 24), new THREE.MeshStandardMaterial({ color: statusColor(data), emissive: statusColor(data), emissiveIntensity: 0.35 }))
        : new THREE.Mesh(new THREE.BoxGeometry(4.22, 0.08, 1.62), new THREE.MeshStandardMaterial({ color: statusColor(data), emissive: statusColor(data), emissiveIntensity: 0.35 }))
      top.position.y = (isAp ? height * 0.6 : height) + 0.04
      group.add(body, top)
      nodeMeshes.set(node.id, { body, top })
      if (node.dim) body.material.transparent = top.material.transparent = true
      if (node.dim) body.material.opacity = top.material.opacity = 0.45
      if (node.role === 'routes' || node.role === 'island') top.material.emissiveIntensity = 0.6
    } else if (node.kind === 'cloud') {
      // Three puffs, so it reads as a cloud from the side and from above.
      const material = new THREE.MeshStandardMaterial({ color: dark.value ? 0x5c6675 : 0xd5dce6, roughness: 1 })
      for (const [x, radius] of [[-1.1, 0.75], [0, 1.1], [1.2, 0.85]]) {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(radius, 20, 14), material)
        puff.scale.y = 0.7
        puff.position.set(x, radius * 0.7, 0)
        group.add(puff)
      }
    } else {
      const material = new THREE.MeshStandardMaterial({ color: GREY, transparent: true, opacity: node.kind === 'subnet' ? 0.3 : 0.55 })
      body = node.kind === 'subnet'
        ? new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 0.2, 24), material)
        : new THREE.Mesh(new THREE.BoxGeometry(2.6, FLOOR_TOP * 0.6, 1.2), material)
      body.position.y = node.kind === 'subnet' ? 0.1 : FLOOR_TOP * 0.3
      group.add(body)
    }
    group.traverse((o) => { if (o.isMesh) o.userData.pick = pick })
    pickables.push(...group.children)

    if (node.id === props.selectedId) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(2.6, 2.9, 40), new THREE.MeshBasicMaterial({ color: lineColor('primary'), side: THREE.DoubleSide }))
      ring.rotation.x = -Math.PI / 2
      ring.position.y = 0.02
      group.add(ring)
    }
    const isSelected = node.id === props.selectedId
    if (isSelected || node.kind === 'device' || node.kind === 'cloud' || node.kind === 'hop' || fewNodes) {
      const name = data.name || data.sysName || node.id
      const tag = label(name, isSelected ? data.ipAddress || data.mgmtIp : null, node.dim && !['cloud', 'hop'].includes(node.kind) && !isSelected ? 'map3d-label-dim' : '')
      tag.position.set(0, (node.kind === 'cloud' ? 1.6 : FLOOR_TOP) + 0.3, 0)
      tag.center.set(0.5, 1.25) // above the device, not over it
      group.add(tag)
    }
    content.add(group)
  }

  for (const link of p.links) {
    const edge = props.graph.edges.find((e) => e.id === link.id)
    const pick = { type: 'edge', data: edge }
    if (link.stp === 'blocked') {
      const material = new THREE.MeshBasicMaterial({ color: linkColor({}), transparent: true, opacity: Math.min(linkOpacity(link), 0.55), depthWrite: false })
      addPicked(dashedRod(link.a, link.b, 0.07, material), pick)
    } else {
      const material = new THREE.MeshBasicMaterial({ color: linkColor(link), transparent: true, opacity: linkOpacity(link), depthWrite: false })
      addPicked(rod(link.a, link.b, link.status === 'carried' ? 0.11 : 0.07, material), pick)
    }
    for (const stop of link.stops) {
      const opacity = link.faded ? 0.3 : link.stp === 'blocked' ? 0.95 : 0.6
      addPicked(stpCollar(stop, new THREE.MeshBasicMaterial({ color: lineColor('warning'), transparent: true, opacity, depthWrite: false })), pick)
    }
  }

  for (const line of p.beyond) {
    const material = new THREE.MeshBasicMaterial({
      color: line.down ? lineColor('error') : linkColor({}), transparent: true, opacity: line.faded ? 0.18 : 0.8, depthWrite: false
    })
    const pick = { type: 'edge', data: { ...props.graph.beyond.edges.find((e) => e.id === line.id), beyond: true } }
    addPicked(line.dashed ? dashedRod(line.a, line.b, 0.07, material) : rod(line.a, line.b, 0.07, material), pick)
  }

  buildVlanLayers(p)

  if (props.vxlan) {
    // The overlay plane spans the VTEPs, not the whole floor, so it reads as its own layer.
    const rings = p.vteps.length ? p.vteps.map((v) => v.at) : [[centerX, 0, centerZ]]
    const vx = rings.map((a) => a[0])
    const vz = rings.map((a) => a[2])
    const planeSpan = Math.max(Math.max(...vx) - Math.min(...vx), Math.max(...vz) - Math.min(...vz)) + 10
    const plane = new THREE.GridHelper(planeSpan, Math.max(4, Math.round(planeSpan / 2)), lineColor('primary'), lineColor('primary'))
    plane.material.transparent = true
    plane.material.opacity = 0.22
    plane.material.depthWrite = false
    plane.position.set((Math.max(...vx) + Math.min(...vx)) / 2, p.bounds.overlayY, (Math.max(...vz) + Math.min(...vz)) / 2)
    content.add(plane)

    for (const vtep of p.vteps) {
      const color = vtep.role === 'isolated' ? lineColor('warning') : lineColor('info')
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.12, 12, 40), new THREE.MeshBasicMaterial({ color }))
      ring.rotation.x = Math.PI / 2
      ring.position.copy(v3(vtep.at))
      ring.userData.pick = { type: 'node', id: vtep.nodeId }
      pickables.push(ring)
      // Where a VLAN tier joins this VTEP, the join's beam (in the tier's color) replaces the tether.
      const joined = p.joins.some((j) => j.nodeId === vtep.nodeId)
      const tether = joined ? null : beam(vtep.from, vtep.at, color, 0.32, { type: 'node', id: vtep.nodeId })
      const ips = nodesById.value.get(vtep.nodeId)?.data?.vxlan?.sourceIps || []
      const tag = label(`VTEP ${ips.join(', ') || '?'}`, null, 'map3d-label-vtep')
      tag.position.copy(v3(vtep.at)).add(new THREE.Vector3(0, 0.3, 0))
      tag.center.set(0.5, 1.4)
      content.add(ring, tag)
      if (tether) content.add(tether)
    }

    for (const tunnel of p.tunnels) {
      const curve = new THREE.QuadraticBezierCurve3(v3(tunnel.a), v3(tunnel.control), v3(tunnel.b))
      const color = lineColor(TunnelStatusInfo[tunnel.status]?.color)
      const mesh = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 48, 0.12, 8, false),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: tunnel.status === 'carried' ? 0.75 : 0.55, depthWrite: false })
      )
      const t = props.graph.vxlan?.tunnels?.find((x) => x.id === tunnel.id)
      mesh.userData.pick = { type: 'edge', data: t ? { ...t, tunnel: true } : null }
      pickables.push(mesh)
      content.add(mesh)
    }
  }

  if (!fitted && p.nodes.length) {
    fitted = true
    fit(false)
  }
  buildRide()
  requestRender()
}

/**
 * VLAN tiers: a translucent plane per VLAN over the devices that carry it,
 * pads, spans along the links, a marker where it is routed, a ring where a
 * device carrying it has no L2 path to a gateway, and its VXLAN extension.
 */
function buildVlanLayers(p) {
  for (const layer of p.vlanLayers) {
    const color = layer.color
    if (layer.extent) {
      const margin = 3
      const w = layer.extent.maxX - layer.extent.minX + margin * 2
      const d = layer.extent.maxZ - layer.extent.minZ + margin * 2
      const cx = (layer.extent.minX + layer.extent.maxX) / 2
      const cz = (layer.extent.minZ + layer.extent.maxZ) / 2
      const sheet = new THREE.Mesh(
        new THREE.PlaneGeometry(w, d),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: dark.value ? 0.07 : 0.09, side: THREE.DoubleSide, depthWrite: false })
      )
      sheet.rotation.x = -Math.PI / 2
      sheet.position.set(cx, layer.y - 0.05, cz)
      const edge = new THREE.LineSegments(new THREE.EdgesGeometry(sheet.geometry), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.55 }))
      edge.rotation.copy(sheet.rotation)
      edge.position.copy(sheet.position)
      const names = layer.entry?.names?.length ? ` · ${layer.entry.names.join(' / ')}` : ''
      const tag = label(`VLAN ${layer.vlan}${names}`, null, 'map3d-label-layer')
      tag.element.style.borderLeftColor = color
      // The front-right corner: tiers are furthest apart on screen at the front.
      tag.position.set(cx + w / 2, layer.y, cz + d / 2)
      tag.center.set(1, 1)
      content.add(sheet, edge, tag)
    }

    const padMaterial = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.35 })
    const inferredMaterial = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.2, transparent: true, opacity: 0.55 })
    const haloMaterial = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: dark.value ? 0.3 : 0.35, side: THREE.DoubleSide, depthWrite: false })
    for (const pad of layer.pads) {
      if (pad.edgeKind === 'transit') {
        // Passes the VLAN between links only: a hollow pad.
        const hollow = new THREE.Mesh(new THREE.TorusGeometry(0.75, 0.12, 10, 32), padMaterial)
        hollow.rotation.x = Math.PI / 2
        hollow.position.copy(v3(pad.at))
        hollow.userData.pick = { type: 'node', id: pad.nodeId }
        pickables.push(hollow)
        content.add(hollow)
      } else {
        const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 0.14, 24), pad.inferred ? inferredMaterial : padMaterial)
        disc.position.copy(v3(pad.at))
        disc.userData.pick = { type: 'node', id: pad.nodeId }
        pickables.push(disc)
        content.add(disc)
      }
      if (pad.management) {
        // Managed on this VLAN: a square frame around the pad.
        const frame = new THREE.Mesh(new THREE.TorusGeometry(1.25, 0.07, 6, 4), new THREE.MeshBasicMaterial({ color: lineColor('primary') }))
        frame.rotation.set(Math.PI / 2, 0, Math.PI / 4)
        frame.position.copy(v3(pad.at))
        content.add(frame)
      }
      if (pad.reach) {
        // Hosts on the VLAN here: a halo, wider with more ports and clients,
        // its rim in the tier's color; a dot on the rim per watched device.
        const halo = new THREE.Mesh(new THREE.RingGeometry(0.85, pad.reach, 40), haloMaterial)
        halo.rotation.x = -Math.PI / 2
        halo.position.copy(v3(pad.at)).add(new THREE.Vector3(0, -0.02, 0))
        halo.userData.pick = { type: 'node', id: pad.nodeId }
        pickables.push(halo)
        const rim = new THREE.Mesh(new THREE.TorusGeometry(pad.reach, 0.05, 6, 48), new THREE.MeshBasicMaterial({ color }))
        rim.rotation.x = Math.PI / 2
        rim.position.copy(halo.position)
        content.add(halo, rim)
        pad.edge.watched.slice(0, 12).forEach((w, i, all) => {
          const angle = (i / all.length) * Math.PI * 2 + Math.PI / 4
          const dot = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 8), new THREE.MeshStandardMaterial({ color: lineColor('info'), emissive: lineColor('info'), emissiveIntensity: 0.4 }))
          dot.position.copy(halo.position).add(new THREE.Vector3(Math.cos(angle) * pad.reach, 0.22, Math.sin(angle) * pad.reach))
          content.add(dot)
        })
        if (pad.nodeId === props.selectedId) {
          const tag = label(`VLAN ${layer.vlan}: ${edgeCountText(pad.edge)}`, null, 'map3d-label-vni')
          tag.position.copy(v3(pad.at)).add(new THREE.Vector3(pad.reach, 0, 0))
          tag.center.set(0, 0.5)
          content.add(tag)
        }
      }
      if (pad.role === 'routes') {
        const gateway = new THREE.Mesh(new THREE.OctahedronGeometry(0.45), new THREE.MeshStandardMaterial({ color: lineColor('primary'), emissive: lineColor('primary'), emissiveIntensity: 0.4 }))
        gateway.position.copy(v3(pad.at)).add(new THREE.Vector3(0, 0.6, 0))
        gateway.userData.pick = { type: 'node', id: pad.nodeId }
        pickables.push(gateway)
        content.add(gateway)
      } else if (pad.role === 'island') {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.08, 10, 40), new THREE.MeshBasicMaterial({ color: lineColor('warning') }))
        ring.rotation.x = Math.PI / 2
        ring.position.copy(v3(pad.at))
        content.add(ring)
      }
    }

    for (const span of layer.spans) {
      const carried = span.status === 'carried'
      const pick = { type: 'edge', data: props.graph.edges.find((e) => e.id === span.edgeId) }
      const material = new THREE.MeshBasicMaterial({
        color: carried ? color : lineColor('warning'), transparent: true, opacity: span.blocked ? 0.5 : carried ? 0.9 : 0.7, depthWrite: false
      })
      addPicked(span.blocked ? dashedRod(span.a, span.b, 0.06, material) : rod(span.a, span.b, carried ? 0.1 : 0.06, material), pick)
      for (const stop of span.stops) {
        addPicked(stpCollar(stop, new THREE.MeshBasicMaterial({ color: lineColor('warning'), transparent: true, opacity: 0.95, depthWrite: false })), pick)
      }
    }

    for (const bridge of layer.bridges) {
      const curve = new THREE.QuadraticBezierCurve3(v3(bridge.a), v3(bridge.control), v3(bridge.b))
      const mesh = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 40, 0.08, 8, false),
        new THREE.MeshBasicMaterial({ color: bridge.status === 'carried' ? color : lineColor(TunnelStatusInfo[bridge.status]?.color), transparent: true, opacity: 0.6, depthWrite: false })
      )
      const t = props.graph.vxlan?.tunnels?.find((x) => x.id === bridge.tunnelId)
      mesh.userData.pick = { type: 'edge', data: t ? { ...t, tunnel: true } : null }
      pickables.push(mesh)
      const tag = label(`VNI ${bridge.vni}`, null, 'map3d-label-vni')
      tag.position.copy(v3(arcPoint(bridge.a, bridge.control, bridge.b, 0.5)))
      tag.center.set(0.5, 1.3)
      content.add(mesh, tag)
    }
  }

  // Each device's column: a beam per segment, in the color of the tier it rises into.
  for (const riser of p.risers) {
    for (const segment of riser.segments) {
      content.add(beam(segment.from, segment.to, segment.color, 0.3, { type: 'node', id: riser.nodeId }))
    }
  }

  // A VLAN carried over VXLAN: a beam from the pad up to the VTEP's ring.
  for (const join of p.joins) {
    const layer = p.vlanLayers.find((l) => l.vlan === join.vlan)
    content.add(beam(join.a, join.b, layer?.color || GREY, 0.36))
  }
}

/**
 * A beam of light between two points: a translucent sleeve around a brighter
 * core. Additive in the dark theme so it glows; plain blending in light ones,
 * where additive washes out to white. `pick` makes the sleeve clickable.
 */
function beam(a, b, color, radius, pick = null) {
  const blending = dark.value ? THREE.AdditiveBlending : THREE.NormalBlending
  const group = new THREE.Group()
  const sleeve = rod(a, b, radius, new THREE.MeshBasicMaterial({
    color, transparent: true, opacity: dark.value ? 0.22 : 0.3, depthWrite: false, blending
  }))
  const core = rod(a, b, radius * 0.3, new THREE.MeshBasicMaterial({
    color, transparent: true, opacity: 0.9, depthWrite: false, blending
  }))
  group.add(sleeve, core)
  if (pick) {
    sleeve.userData.pick = pick
    pickables.push(sleeve)
  }
  return group
}

/** Status changes only recolor; they never rebuild or move the camera. */
function recolor() {
  for (const [id, { top }] of nodeMeshes) {
    const color = statusColor(nodesById.value.get(id)?.data)
    top.material.color.set(color)
    top.material.emissive.set(color)
  }
  requestRender()
}

// --- camera ---

function cameraGoal(center, distance, overhead = false) {
  // From the side enough that the overlay plane stands apart from the floor.
  const offset = overhead ? new THREE.Vector3(0, distance, 0.01) : new THREE.Vector3(0, distance * 0.6, distance * 0.85)
  return { target: center, position: center.clone().add(offset) }
}

function moveCamera(goal, animate = true) {
  if (!controls) return
  if (!animate || reducedMotion) {
    controls.target.copy(goal.target)
    camera.position.copy(goal.position)
    controls.update()
    requestRender()
    return
  }
  cameraAnim = {
    fromTarget: controls.target.clone(),
    fromPosition: camera.position.clone(),
    goal,
    start: performance.now(),
    duration: 450
  }
  requestRender()
}

function stepCamera(now) {
  const t = Math.min(1, (now - cameraAnim.start) / cameraAnim.duration)
  const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
  controls.target.lerpVectors(cameraAnim.fromTarget, cameraAnim.goal.target, e)
  camera.position.lerpVectors(cameraAnim.fromPosition, cameraAnim.goal.position, e)
  controls.update()
  if (t >= 1) cameraAnim = null
  return !!cameraAnim
}

function sceneCenter() {
  const b = plan.value.bounds
  return new THREE.Vector3((b.minX + b.maxX) / 2, b.top / 2, (b.minZ + b.maxZ) / 2)
}

function fitDistance() {
  // Distance at which the floor's bounding circle fills the narrower side.
  const radius = plan.value.bounds.radius + 2
  const halfFov = THREE.MathUtils.degToRad(camera.fov) / 2
  const halfFovX = Math.atan(Math.tan(halfFov) * camera.aspect)
  // The oblique view foreshortens depth, so a landscape view can come closer.
  return (radius / Math.tan(Math.min(halfFov, halfFovX))) * (camera.aspect >= 1 ? 0.62 : 1.1)
}

function fit(animate = true) {
  if (!camera) return
  moveCamera(cameraGoal(sceneCenter(), fitDistance()), animate)
}

function topView() {
  if (!camera) return
  moveCamera(cameraGoal(sceneCenter(), fitDistance() * 1.1, true))
}

function focusNode(id) {
  const node = plan.value.nodes.find((n) => n.id === id)
  if (!node || !camera) return
  moveCamera(cameraGoal(new THREE.Vector3(node.x, FLOOR_TOP, node.z), 14))
}

// --- picking ---

const raycaster = new THREE.Raycaster()
let downAt = null

function pickAt(event) {
  const rect = renderer.domElement.getBoundingClientRect()
  const pointer = new THREE.Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1
  )
  raycaster.setFromCamera(pointer, camera)
  const hits = raycaster.intersectObjects(pickables, false).filter((h) => h.object.userData.pick)
  // Links start at a device's centre, above its top: a device under the
  // pointer wins over the links that end on it.
  const hit = hits.find((h) => h.object.userData.pick.type === 'node') || hits[0]
  return hit?.object.userData.pick || null
}

function onPointerDown(event) {
  downAt = { x: event.clientX, y: event.clientY }
}

function onPointerUp(event) {
  if (!downAt) return
  const moved = Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y)
  downAt = null
  if (moved > 5) return // a drag turned the camera
  const pick = pickAt(event)
  if (!pick) emit('pane-click')
  else if (pick.type === 'node') emit('node-click', { id: pick.id })
  else if (pick.data) emit('edge-click', pick.data)
}

let hoverQueued = false
function onPointerMove(event) {
  if (hoverQueued || event.buttons) return
  hoverQueued = true
  requestAnimationFrame(() => {
    hoverQueued = false
    if (!renderer) return
    const pick = pickAt(event)
    renderer.domElement.style.cursor = pick ? 'pointer' : ''
    const data = pick?.type === 'node' ? nodesById.value.get(pick.id)?.data : null
    renderer.domElement.title = data ? [data.name || data.sysName, data.ipAddress || data.mgmtIp].filter(Boolean).join(' · ') : ''
  })
}

// --- the ride ---

const stopPoints = computed(() => {
  if (!props.ride?.hops?.length) return []
  return props.ride.hops.map((hop) => hopPoints(plan.value, hop))
})

function buildRide() {
  if (!rideGroup) return
  clearGroup(rideGroup)
  // A rebuild mid-hop lands the marker at once, so a playing ride goes on.
  const interrupted = rideAnim?.index
  marker = null
  rideAnim = null
  if (interrupted !== undefined) emit('ride-arrived', interrupted)
  const legs = stopPoints.value
  if (!legs.length || legs.some((l) => !l.length)) return
  const color = lineColor('warning')
  legs.forEach((points, i) => {
    // A host joining its switch, or routing on one device off the tiers: no line.
    const length = points.slice(1).reduce((sum, p, j) => sum + Math.hypot(p[0] - points[j][0], p[1] - points[j][1], p[2] - points[j][2]), 0)
    if (length < 0.01) return
    // Between two routers nobody read: a thin, faint line, not a link.
    const gap = props.ride.hops[i]?.kind === 'gap'
    const curve = new THREE.CatmullRomCurve3(points.map(v3))
    rideGroup.add(new THREE.Mesh(
      new THREE.TubeGeometry(curve, Math.max(2, points.length * 2), gap ? 0.03 : 0.07, 8, false),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: gap ? 0.2 : 0.45, depthWrite: false })
    ))
  })
  marker = new THREE.Group()
  marker.add(new THREE.Mesh(new THREE.SphereGeometry(0.45, 20, 14), new THREE.MeshBasicMaterial({ color })))
  const halo = new THREE.Mesh(new THREE.SphereGeometry(0.8, 20, 14), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.25, depthWrite: false }))
  marker.add(halo)
  rideGroup.add(marker)
  placeMarker(props.rideIndex)
}

function placeMarker(index) {
  const legs = stopPoints.value
  if (!marker || !legs.length) return
  const point = index <= 0 ? legs[0][0] : legs[Math.min(index, legs.length) - 1].at(-1)
  marker.position.copy(v3(point))
  requestRender()
}

function stepRide(now) {
  const { points, start, duration, index } = rideAnim
  const t = Math.min(1, (now - start) / duration)
  const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
  // Even speed along the polyline (the arc has many points).
  const lengths = []
  let total = 0
  for (let i = 1; i < points.length; i++) {
    const d = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1], points[i][2] - points[i - 1][2])
    lengths.push(d)
    total += d
  }
  let along = e * total
  let i = 0
  while (i < lengths.length - 1 && along > lengths[i]) along -= lengths[i++]
  const f = lengths[i] ? along / lengths[i] : 1
  const a = points[i]
  const b = points[i + 1] || a
  marker.position.set(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f)
  if (t >= 1) {
    rideAnim = null
    emit('ride-arrived', index)
    return false
  }
  return true
}

watch(() => props.rideIndex, (index, previous) => {
  const legs = stopPoints.value
  if (!marker || !legs.length) return
  if (index === previous + 1 && index <= legs.length && !reducedMotion) {
    const points = legs[index - 1]
    const length = points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - points[i][0], p[1] - points[i][1], p[2] - points[i][2]), 0)
    rideAnim = { points, start: performance.now(), duration: Math.min(2400, 500 + length * 70) / props.rideSpeed, index }
    requestRender()
    return
  }
  rideAnim = null
  placeMarker(index)
  emit('ride-arrived', index)
})

// --- lifecycle ---

const structureKey = computed(() => [
  props.graph.nodes.map((n) => n.id).join('|'),
  props.graph.edges.map((e) => e.id).join('|'),
  (props.graph.beyond?.edges || []).map((e) => e.id).join('|'),
  props.vlan, props.vlans.join(','), props.vni, props.vxlan, props.showMismatches, props.selectedId,
  JSON.stringify(props.savedPositions || {})
].join('#'))
const statusKey = computed(() => props.graph.nodes.map((n) => statusColor(n.data)).join('|'))

watch([structureKey, () => props.vlanRoles, () => props.vxlanRoles, () => props.graph], () => build())
watch(colors, () => build())
watch(statusKey, () => recolor())
watch(() => props.ride, () => buildRide())

onMounted(init)

onBeforeUnmount(() => {
  if (frame) cancelAnimationFrame(frame)
  resizeObserver?.disconnect()
  if (renderer) {
    renderer.domElement.removeEventListener('pointerdown', onPointerDown)
    renderer.domElement.removeEventListener('pointerup', onPointerUp)
    renderer.domElement.removeEventListener('pointermove', onPointerMove)
  }
  controls?.dispose()
  if (scene) disposeTree(scene)
  renderer?.dispose()
  renderer?.domElement.remove()
  labelRenderer?.domElement.remove()
  renderer = labelRenderer = scene = camera = controls = content = rideGroup = marker = null
})

defineExpose({ focusNode, fit: () => fit(), relayout: () => fit() })
</script>

<style scoped>
.topology-canvas-3d {
  position: absolute;
  inset: 0;
}

.map3d-host {
  position: absolute;
  inset: 0;
  overflow: hidden;
  /* CSS2DRenderer gives each label a z-index: keep them under the map's overlays. */
  isolation: isolate;
  z-index: 0;
}

.map3d-host :deep(canvas) {
  display: block;
  touch-action: none;
}

.map3d-host :deep(.map3d-labels) {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
}

.map3d-host :deep(.map3d-label) {
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 11px;
  line-height: 1.25;
  text-align: center;
  white-space: nowrap;
  color: rgb(var(--v-theme-on-surface));
  background: rgba(var(--v-theme-surface), 0.85);
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
}

.map3d-host :deep(.map3d-label-sub) {
  font-size: 11px;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}

.map3d-host :deep(.map3d-label-dim) {
  opacity: 0.6;
}

.map3d-host :deep(.map3d-label-layer) {
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  border-left-width: 4px;
}

.map3d-host :deep(.map3d-label-vni) {
  font-size: 10px;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}

.map3d-host :deep(.map3d-label-vtep) {
  font-size: 11px;
  color: rgb(var(--v-theme-primary-text));
}

.map3d-controls {
  position: absolute;
  left: 12px;
  bottom: 12px;
  z-index: 4;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.map3d-unsupported {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
</style>
