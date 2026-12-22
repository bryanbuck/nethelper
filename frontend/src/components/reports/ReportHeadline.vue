<template>
  <v-row dense class="mb-3">
    <v-col v-for="h in items" :key="h.key" cols="6" md="4" :lg="items.length === 4 ? 3 : 4">
      <v-card class="h-100" :to="linkOf(h)">
        <v-card-text>
          <div class="text-body-2 text-medium-emphasis">{{ h.label }}</div>
          <div class="d-flex align-center ga-2">
            <span class="text-h5 font-weight-bold">{{ formatValue(h.value, h.kind) }}</span>
            <v-icon v-if="TONES[h.tone]" size="20" :color="h.tone" :icon="TONES[h.tone].icon" :aria-label="TONES[h.tone].label" />
          </div>
          <div v-if="h.detail" class="text-caption text-medium-emphasis">{{ h.detail }}</div>
        </v-card-text>
      </v-card>
    </v-col>
  </v-row>
</template>

<script setup>
import { formatValue } from '@/models/reports'

defineProps({
  items: { type: Array, required: true },
  linkOf: { type: Function, default: () => undefined }
})

const TONES = {
  success: { icon: 'mdi-check-circle', label: 'Good' },
  warning: { icon: 'mdi-alert', label: 'Needs a look' },
  error: { icon: 'mdi-alert-circle', label: 'Low' }
}
</script>
