<template>
  <v-list-item class="py-3" :title="title" :subtitle="subtitle">
    <template #prepend>
      <v-icon>{{ isHop ? 'mdi-router' : cloudIcon(cloud?.data.cloud) }}</v-icon>
    </template>
    <template #append>
      <v-btn icon="mdi-close" variant="text" size="small" @click="emit('close')" />
    </template>
  </v-list-item>
  <v-divider />
  <v-list density="compact">
    <v-list-item
      v-for="l in shownLines"
      :key="l.id"
      :title="nameOf(l.target)"
      class="wrap-title"
      @click="emit('focus', l.target)"
    >
      <template #prepend>
        <v-icon size="18" :color="l.up === false ? 'error' : undefined">{{ l.how === 'route' ? 'mdi-dots-horizontal' : l.how === 'hop' ? 'mdi-routes' : 'mdi-lan' }}</v-icon>
      </template>
      <div v-if="beyondLabel(l)" class="text-body-2">{{ beyondLabel(l) }}</div>
      <div class="text-caption text-medium-emphasis">{{ beyondText(l, wanOf(l)) }}</div>
      <div v-if="wanOf(l)?.publicIp" class="text-caption text-medium-emphasis">Public address: {{ wanOf(l).publicIp }}</div>
      <div v-if="l.how === 'uplink' && wanOf(l)?.collectedAt" class="text-caption text-medium-emphasis">Read {{ formatTime(wanOf(l).collectedAt) }}</div>
      <div v-if="l.usedBy?.length > 1" class="text-caption text-medium-emphasis">Used by {{ l.usedBy.map((d) => d.name).join(', ') }}</div>
    </v-list-item>
    <v-list-item v-if="!shownLines.length" title="Nothing on this map connects to it" class="text-medium-emphasis" />
  </v-list>
  <div v-if="cloud?.data.cloud === 'unknown'" class="px-4 pb-2 text-caption text-medium-emphasis">
    Nothing shows where these default routes lead. Draw a cloud on the device to name it.
  </div>
  <div v-if="isHop && !line" class="px-4 pb-2 text-caption text-medium-emphasis">
    No device or neighbor on this network has this address. Add the gateway to the inventory with this address to name it.
  </div>
  <div v-if="canEdit && cloud?.data.manual" class="pa-4">
    <v-btn variant="tonal" prepend-icon="mdi-pencil" @click="emit('edit', cloud)">Edit cloud</v-btn>
  </div>
</template>

<script setup>
/** The map's details for a cloud or a gateway that is nowhere on the map (kind `hop`), or for one line from it (`line`). */
import { computed } from 'vue'
import { CloudKindInfo, beyondLabel, beyondText, cloudIcon } from '@/models/topology-beyond'

const props = defineProps({
  cloud: { type: Object, default: null },
  line: { type: Object, default: null },
  lines: { type: Array, default: () => [] },
  nodesById: { type: Map, required: true },
  canEdit: { type: Boolean, default: false },
  formatTime: { type: Function, required: true }
})
const emit = defineEmits(['close', 'focus', 'edit'])

const isHop = computed(() => props.cloud?.kind === 'hop')
const nameOf = (id) => props.nodesById.get(id)?.data.name || id
const wanOf = (line) => props.nodesById.get(line.target)?.data.wan
const shownLines = computed(() => (props.line ? [props.line] : props.lines))
const title = computed(() => (props.line ? `${props.cloud?.data.name} ↔ ${nameOf(props.line.target)}` : props.cloud?.data.name))
const subtitle = computed(() => {
  if (isHop.value) return 'Gateway, not in inventory'
  if (props.cloud?.kind === 'device') return 'Default route'
  if (props.line) return 'Beyond the gateways'
  return props.cloud?.data.manual ? `${CloudKindInfo[props.cloud.data.cloud]?.label}, drawn by hand` : 'Beyond the gateways'
})
</script>

<style scoped>
.wrap-title :deep(.v-list-item-title) {
  white-space: normal;
}
</style>
