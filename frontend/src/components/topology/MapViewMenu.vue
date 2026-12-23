<template>
  <v-menu :close-on-content-click="false" location="bottom end">
    <template #activator="{ props: menu }">
      <ActionButton
        v-bind="menu"
        variant="text"
        icon="mdi-eye-settings-outline"
        label="View"
        :compact="compact"
        :badge="hidden.count"
      />
    </template>
    <v-card width="350" class="map-view-menu">
      <v-card-text class="py-3">
        <v-btn-toggle
          :model-value="preset"
          density="compact"
          variant="outlined"
          divided
          class="w-100"
          aria-label="How much to show"
          @update:model-value="applyPreset"
        >
          <v-btn v-for="name in presets" :key="name" :value="name" size="small" class="flex-grow-1 text-capitalize">{{ name }}</v-btn>
        </v-btn-toggle>

        <template v-if="!is3d">
          <div class="text-subtitle-2 mt-3">Device cards</div>
          <v-radio-group
            :model-value="view.cards"
            inline
            density="compact"
            hide-details
            aria-label="Device cards"
            @update:model-value="set('cards', $event)"
          >
            <v-radio v-for="style in CARD_STYLES" :key="style" :value="style" :label="style" class="text-capitalize" />
          </v-radio-group>
        </template>

        <div class="text-subtitle-2 mt-3">Show</div>
        <v-checkbox
          v-for="option in options"
          :key="option.key"
          :model-value="view[option.key]"
          :label="option.label"
          density="compact"
          hide-details
          @update:model-value="set(option.key, $event)"
        />
        <v-checkbox
          :model-value="discovered"
          label="Hosts found by Discovery"
          density="compact"
          hide-details
          :disabled="discoveredDisabled"
          :title="discoveredDisabled ? 'Only with all sites shown' : undefined"
          @update:model-value="emit('update:discovered', $event)"
        />

        <div class="text-subtitle-2 mt-3">Highlight</div>
        <template v-if="!is3d">
          <v-checkbox
            :model-value="view.dimOnline"
            label="Fade devices that are online"
            density="compact"
            hide-details
            @update:model-value="set('dimOnline', $event)"
          />
        </template>
        <v-checkbox
          :model-value="mismatches"
          :label="mismatchCount ? `VLAN mismatches (${mismatchCount})` : 'VLAN mismatches'"
          :title="mismatchesDisabled ? 'Not while a VLAN or VXLAN is shown' : 'Links where a VLAN both switches have is not allowed on one side, or the untagged VLANs differ'"
          density="compact"
          color="warning"
          hide-details
          :disabled="mismatchesDisabled"
          @update:model-value="emit('update:mismatches', $event)"
        />

        <div v-if="hidden.count" class="text-caption text-medium-emphasis mt-2">
          {{ hidden.count }} hidden<span v-if="hidden.problems" class="text-warning">, {{ hidden.problems }} of them offline or in warning</span>
        </div>

        <v-btn
          v-if="canArrange"
          variant="tonal"
          size="small"
          block
          class="mt-3"
          prepend-icon="mdi-graph-outline"
          title="Lay the map out again, dropping moved devices' places"
          @click="emit('arrange')"
        >
          Auto-arrange
        </v-btn>
        <v-btn
          v-if="canDraw"
          variant="tonal"
          size="small"
          block
          class="mt-2"
          prepend-icon="mdi-cloud-plus-outline"
          title="Draw a network no device reports: an ISP, MPLS, a partner"
          @click="emit('add-cloud')"
        >
          Add a cloud
        </v-btn>
      </v-card-text>
    </v-card>
  </v-menu>
</template>

<script setup>
/** The Network Map's View menu (models/topology-view.js). */
import { computed } from 'vue'
import { useDisplay } from 'vuetify'
import ActionButton from '@/components/common/ActionButton.vue'
import { CARD_STYLES, VIEW_PRESETS, presetOf } from '@/models/topology-view'

const props = defineProps({
  view: { type: Object, required: true },
  is3d: { type: Boolean, default: false },
  hidden: { type: Object, default: () => ({ count: 0, problems: 0 }) },
  discovered: { type: Boolean, default: false },
  discoveredDisabled: { type: Boolean, default: false },
  mismatches: { type: Boolean, default: false },
  mismatchCount: { type: Number, default: 0 },
  mismatchesDisabled: { type: Boolean, default: false },
  canArrange: { type: Boolean, default: false },
  canDraw: { type: Boolean, default: false },
  compact: { type: Boolean, default: false }
})
const emit = defineEmits(['update:view', 'update:discovered', 'update:mismatches', 'arrange', 'add-cloud'])

const { xs } = useDisplay()
const presets = Object.keys(VIEW_PRESETS)
const preset = computed(() => presetOf(props.view))

const options = computed(() => [
  { key: 'portLabels', label: 'Port names on links', only2d: true },
  { key: 'unlinked', label: 'Devices with no links' },
  { key: 'watched', label: 'Watched devices' },
  { key: 'beyond', label: 'Internet and other clouds' },
  { key: 'unmanagedGear', label: 'Network gear not in inventory' },
  { key: 'unmanagedHosts', label: 'Phones and computers not in inventory' },
  // Phones never have the minimap: it would cover a third of the map.
  ...(xs.value ? [] : [{ key: 'minimap', label: 'Minimap', only2d: true }])
].filter((o) => !props.is3d || !o.only2d))

const set = (key, value) => emit('update:view', { ...props.view, [key]: value })
// Clicking the active preset again changes nothing.
const applyPreset = (name) => { if (name) emit('update:view', { ...props.view, ...VIEW_PRESETS[name] }) }
</script>
