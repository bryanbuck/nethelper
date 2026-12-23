<template>
  <div class="topo-node topo-cloud" :class="{ selected }">
    <div class="d-flex align-center ga-2">
      <v-icon size="24" class="topo-meta">{{ cloudIcon(data.cloud) }}</v-icon>
      <div class="flex-grow-1 overflow-hidden">
        <div class="topo-title text-truncate" :title="data.name">{{ data.name }}</div>
        <div v-if="data.manual && CloudKindInfo[data.cloud]?.label !== data.name" class="topo-sub text-truncate">
          {{ CloudKindInfo[data.cloud]?.label }}
        </div>
      </div>
    </div>
    <Handle type="source" :position="Position.Bottom" class="topo-handle" />
  </div>
</template>

<script setup>
/** The Internet or another cloud beyond the gateways (models/topology-beyond.js). */
import { Handle, Position } from '@vue-flow/core'
import { CloudKindInfo, cloudIcon } from '@/models/topology-beyond'

defineProps({
  data: { type: Object, required: true },
  selected: { type: Boolean, default: false }
})
</script>
