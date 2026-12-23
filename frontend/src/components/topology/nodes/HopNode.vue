<template>
  <div class="topo-node topo-ghost topo-hop" :class="{ selected }">
    <Handle type="target" :position="Position.Top" class="topo-handle" />
    <div class="d-flex align-center ga-2">
      <v-icon size="20" class="topo-meta">mdi-router</v-icon>
      <div class="flex-grow-1 overflow-hidden">
        <div class="topo-title text-truncate" :title="data.name">{{ data.name }}</div>
        <div class="topo-sub text-truncate">Not in inventory</div>
      </div>
    </div>
    <Handle type="source" :position="Position.Bottom" class="topo-handle" />
  </div>
</template>

<script setup>
/** A default route's next hop that is nowhere on the map (models/topology-beyond.js). */
import { Handle, Position } from '@vue-flow/core'

defineProps({
  data: { type: Object, required: true },
  selected: { type: Boolean, default: false }
})
</script>
