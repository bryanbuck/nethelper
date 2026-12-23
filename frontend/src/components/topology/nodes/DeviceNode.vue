<template>
  <div
    class="topo-node topo-device"
    :class="[`status-${status}`, `cards-${cards}`, { selected, dimmed: data.dimmed, 'out-of-scope': data.outOfScope, 'no-data': !hasNeighborData }]"
  >
    <!-- Status: a stripe that overlays never fade, a tint when it needs a look -->
    <div class="topo-status" />
    <Handle type="target" :position="Position.Top" class="topo-handle" />
    <div class="d-flex align-center ga-2">
      <!-- No type color: on this card color means status -->
      <v-icon size="22" class="topo-meta" :title="typeInfo.label">{{ typeInfo.icon }}</v-icon>
      <div class="flex-grow-1 overflow-hidden">
        <div class="topo-title text-truncate" :title="data.name">{{ data.name }}</div>
        <div v-if="cards !== 'compact' || status !== 'online'" class="topo-sub text-truncate">
          <strong v-if="status !== 'online'" class="topo-status-text">{{ statusInfo.label }}</strong>
          <template v-if="cards !== 'compact'">
            <span v-if="status !== 'online'"> · </span>{{ data.ipAddress || 'No IP' }}
          </template>
        </div>
      </div>
      <v-tooltip location="top" :text="statusInfo.label">
        <template #activator="{ props: tip }">
          <v-icon v-bind="tip" :color="statusInfo.color" size="20" class="topo-status-icon">{{ statusInfo.icon }}</v-icon>
        </template>
      </v-tooltip>
    </div>
    <div v-if="cards === 'detailed'" class="topo-meta text-truncate mt-1">
      {{ [data.location || 'No location', data.managementMode === 'cloud' ? 'cloud-managed' : 'direct', neighborCountText].filter(Boolean).join(' · ') }}
    </div>
    <div v-if="cards !== 'compact' || hasBadge" class="d-flex align-center ga-1 mt-1">
      <template v-if="cards !== 'compact'">
        <v-icon :color="vendorInfo.color" size="14">{{ vendorInfo.icon }}</v-icon>
        <span class="topo-meta text-truncate">{{ data.model || vendorInfo.label }}</span>
      </template>
      <v-spacer />
      <v-tooltip v-if="!hasNeighborData && cards !== 'compact'" location="bottom" :text="neighborHint">
        <template #activator="{ props: tip }">
          <v-icon v-bind="tip" size="14" class="topo-meta">mdi-lan-pending</v-icon>
        </template>
      </v-tooltip>
      <v-tooltip v-if="vlanBadge" location="bottom" :text="vlanBadge.text">
        <template #activator="{ props: tip }">
          <v-icon v-bind="tip" size="16" :color="vlanBadge.color">{{ vlanBadge.icon }}</v-icon>
        </template>
      </v-tooltip>
      <v-tooltip v-if="data.vlanManaged" location="bottom" :text="`Managed on this VLAN. ${managementText(data.vlans)}; ${inferredFromText(data.vlans).toLowerCase()}.`">
        <template #activator="{ props: tip }">
          <v-icon v-bind="tip" size="16" color="primary">mdi-cog-outline</v-icon>
        </template>
      </v-tooltip>
      <v-tooltip v-if="vxlanBadge" location="bottom" :text="vxlanBadge.text">
        <template #activator="{ props: tip }">
          <v-icon v-bind="tip" size="16" :color="vxlanBadge.color">{{ vxlanBadge.icon }}</v-icon>
        </template>
      </v-tooltip>
      <v-chip v-if="data.outOfScope" size="x-small" variant="tonal">{{ data.location || 'other site' }}</v-chip>
    </div>
    <!-- VLAN overlay: what the VLAN reaches past this device -->
    <div v-if="data.vlanEdge" class="topo-edge d-flex align-center ga-1 mt-1" :title="edgeTitle">
      <v-icon size="14" color="primary">mdi-ethernet</v-icon>
      <span class="text-truncate">{{ edgeCountText(data.vlanEdge) }}</span>
    </div>
    <div v-else-if="data.vlanEdgeKind === 'transit'" class="topo-edge topo-meta mt-1" title="Passes this VLAN between links: no access port or client on it">
      transit only
    </div>
    <Handle type="source" :position="Position.Bottom" class="topo-handle" />
    <!-- VXLAN tunnels attach at the sides, apart from the cabled links. Kept
         after the default handles: an edge without a handle id takes the
         first one of its type. -->
    <Handle id="tunnel-in" type="target" :position="Position.Left" class="topo-handle" />
    <Handle id="tunnel-out" type="source" :position="Position.Right" class="topo-handle" />
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { Handle, Position } from '@vue-flow/core'
import { deviceTypeInfo, DeviceStatusInfo, effectiveStatus } from '@/models/Device'
import { VendorInfo } from '@/models/vendors'
import { edgeCountText, managementText, inferredFromText } from '@/models/topology-vlans'

const props = defineProps({
  data: { type: Object, required: true },
  selected: { type: Boolean, default: false }
})

const typeInfo = computed(() => deviceTypeInfo(props.data.type))
const vendorInfo = computed(() => VendorInfo[props.data.vendor] || VendorInfo.other)

const status = computed(() => effectiveStatus(props.data))
const statusInfo = computed(() => DeviceStatusInfo[status.value] || DeviceStatusInfo.unknown)

// How much the card says: compact | standard | detailed (the map's View menu).
const cards = computed(() => props.data.cards || 'standard')
const neighborCountText = computed(() => {
  const n = props.data.topology?.neighborCount
  return Number.isFinite(n) ? `${n} neighbor${n === 1 ? '' : 's'}` : ''
})

const hasNeighborData = computed(() => props.data.topology?.status === 'ok')

// Set only while the map's VLAN overlay is on (TopologyCanvas adds vlanRole).
const vlanBadge = computed(() => ({
  routes: { icon: 'mdi-router', color: 'primary', text: 'Routes this VLAN (has an address on it)' },
  island: { icon: 'mdi-lan-disconnect', color: 'warning', text: 'Carries this VLAN with no L2 path to a device that routes it' },
  unknown: { icon: 'mdi-help-circle-outline', color: undefined, text: props.data.vlans?.error ? `No VLAN data: ${props.data.vlans.error}` : 'No VLAN data for this device' }
}[props.data.vlanRole] || null))

const edgeTitle = computed(() => {
  const e = props.data.vlanEdge
  if (!e) return ''
  const watched = e.watched.length ? `; watched: ${e.watched.map((w) => w.name).join(', ')}` : ''
  return `${e.accessPorts} access port${e.accessPorts === 1 ? '' : 's'} in this VLAN, ${e.clients} wired client${e.clients === 1 ? '' : 's'} seen on it${watched}`
})

// Set only while the map's VXLAN overlay is on (TopologyCanvas adds vxlanRole).
const vxlanBadge = computed(() => {
  const ips = props.data.vxlan?.sourceIps?.join(', ')
  return {
    vtep: { icon: 'mdi-tunnel-outline', color: 'primary', text: ips ? `VTEP ${ips}` : 'VTEP' },
    isolated: { icon: 'mdi-lan-disconnect', color: 'warning', text: 'Has this VNI but no remote VTEP for it' },
    unknown: { icon: 'mdi-help-circle-outline', color: undefined, text: `No VXLAN data: ${props.data.vxlan?.error || 'not read'}` }
  }[props.data.vxlanRole] || null
})

const hasBadge = computed(() => !!(vlanBadge.value || vxlanBadge.value || props.data.vlanManaged || props.data.outOfScope))

const neighborHint = computed(() => {
  const t = props.data.topology
  if (!t) return 'Neighbors not collected yet'
  return `No neighbor data: ${t.reason || t.status}`
})
</script>
