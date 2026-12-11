<template>
  <div class="map-ride-bar" role="region" aria-label="Path trace">
    <div class="d-flex flex-wrap align-center ga-2">
      <v-icon size="18" color="warning">mdi-map-marker-path</v-icon>
      <v-autocomplete
        :model-value="from"
        :items="items"
        item-title="title"
        item-value="value"
        label="From"
        density="compact"
        variant="outlined"
        hide-details
        class="ride-field"
        @update:model-value="(v) => emit('update:from', v)"
      />
      <v-btn icon="mdi-swap-horizontal" size="small" variant="text" title="Swap ends" aria-label="Swap ends" :disabled="!from || !to" @click="swap" />
      <v-autocomplete
        :model-value="to"
        :items="items"
        item-title="title"
        item-value="value"
        label="To"
        density="compact"
        variant="outlined"
        hide-details
        class="ride-field"
        @update:model-value="(v) => emit('update:to', v)"
      />
      <v-select
        v-if="layers.length"
        :model-value="within"
        :items="withinItems"
        label="Within"
        density="compact"
        variant="outlined"
        hide-details
        class="ride-field ride-field-within"
        @update:model-value="(v) => emit('update:within', v)"
      />
      <v-spacer />
      <v-btn icon="mdi-close" size="small" variant="text" title="Close path trace" aria-label="Close path trace" @click="emit('close')" />
    </div>

    <template v-if="hops.length">
      <div class="d-flex flex-wrap align-center ga-1 mt-2">
        <v-btn icon="mdi-skip-previous" size="small" variant="text" title="Start over" aria-label="Start over" :disabled="index === 0" @click="go(0)" />
        <v-btn icon="mdi-chevron-left" size="small" variant="text" title="Back" aria-label="Back" :disabled="index === 0" @click="go(index - 1)" />
        <v-btn
          :icon="playing ? 'mdi-pause' : 'mdi-play'"
          size="small"
          variant="tonal"
          :title="playing ? 'Pause' : 'Play'"
          :aria-label="playing ? 'Pause' : 'Play'"
          @click="togglePlay"
        />
        <v-btn icon="mdi-chevron-right" size="small" variant="text" title="Next hop" aria-label="Next hop" :disabled="index >= hops.length" @click="go(index + 1)" />
        <v-btn-toggle
          :model-value="speed"
          density="compact"
          variant="text"
          mandatory
          class="ml-1"
          aria-label="Speed"
          @update:model-value="(v) => emit('update:speed', v)"
        >
          <v-btn v-for="s in SPEEDS" :key="s" :value="s" size="small">{{ s }}×</v-btn>
        </v-btn-toggle>
        <span class="text-body-2 ml-2 hop-text" aria-live="polite">
          <strong>{{ index === 0 ? 'Start' : `Hop ${index} of ${hops.length}` }}:</strong>
          {{ index === 0 ? startText : hops[index - 1].text }}
        </span>
      </div>
      <div class="text-caption text-medium-emphasis mt-1">{{ path.note }}</div>
      <div
        v-for="(line, i) in stpLines"
        :key="i"
        class="text-caption"
        :class="line.warn ? 'text-warning' : 'text-medium-emphasis'"
      >
        {{ line.text }}
      </div>
    </template>
    <div v-else-if="path?.reason && from && to" class="text-body-2 text-warning mt-2">{{ path.reason }}</div>
    <div v-if="hint" class="text-caption text-medium-emphasis mt-1">{{ hint }}</div>
  </div>
</template>

<script setup>
/**
 * The 3D map's path trace controls: pick the two ends, then step or play the
 * ride hop by hop. The path itself is models/topology-path.js tracePath();
 * the canvas animates the marker and reports each arrival.
 */
import { computed } from 'vue'
import { pathStpLines } from '@/models/topology-path'

const SPEEDS = [0.5, 1, 2]

const props = defineProps({
  from: { type: String, default: null },
  to: { type: String, default: null },
  items: { type: Array, default: () => [] },
  path: { type: Object, default: null },
  index: { type: Number, default: 0 },
  playing: { type: Boolean, default: false },
  speed: { type: Number, default: 1 },
  hint: { type: String, default: '' },
  fromName: { type: String, default: '' },
  // The VLAN tiers shown, and the one the ride stays on (null: any link)
  layers: { type: Array, default: () => [] },
  within: { type: Number, default: null }
})

const emit = defineEmits(['update:from', 'update:to', 'update:index', 'update:playing', 'update:speed', 'update:within', 'close'])

const withinItems = computed(() => [
  { title: 'Any link', value: null },
  ...props.layers.map((v) => ({ title: `VLAN ${v} layer`, value: v }))
])

const hops = computed(() => props.path?.hops || [])
const stpLines = computed(() => pathStpLines(props.path))
const startText = computed(() => `${props.fromName || 'the first device'}, ${hops.value.length} hop${hops.value.length === 1 ? '' : 's'} to go`)

function go(i) {
  emit('update:playing', false)
  emit('update:index', Math.max(0, Math.min(hops.value.length, i)))
}

function togglePlay() {
  if (props.playing) {
    emit('update:playing', false)
    return
  }
  // Play at the end starts over.
  if (props.index >= hops.value.length) emit('update:index', 0)
  emit('update:playing', true)
}

function swap() {
  const { from, to } = props
  emit('update:from', to)
  emit('update:to', from)
}
</script>

<style scoped>
.map-ride-bar {
  position: absolute;
  left: 64px;
  right: 12px;
  bottom: 12px;
  z-index: 5;
  max-width: 900px;
  padding: 8px 12px;
  border-radius: 8px;
  background: rgb(var(--v-theme-surface));
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
}

.ride-field {
  min-width: 180px;
  max-width: 280px;
}

.ride-field-within {
  min-width: 150px;
  max-width: 180px;
}

.hop-text {
  flex: 1 1 260px;
}

@media (max-width: 599.98px) {
  .map-ride-bar {
    left: 8px;
    right: 8px;
    bottom: 8px;
  }

  .ride-field {
    flex: 1 1 100%;
    max-width: none;
    min-width: 0;
  }
}
</style>
