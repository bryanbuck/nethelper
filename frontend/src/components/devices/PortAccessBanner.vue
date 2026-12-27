<template>
  <!-- Why the switch itself can't be read (no IP address, no or a refused credential), and the way to fix it -->
  <v-alert :type="banner.type" variant="tonal" density="compact">
    <div class="font-weight-medium">{{ banner.title }}</div>
    <div v-for="line in banner.lines" :key="line" class="text-body-2">{{ line }}</div>
    <template v-if="banner.actions.length" #append>
      <div class="d-flex flex-wrap ga-2">
        <v-btn
          v-for="(item, i) in banner.actions"
          :key="item.action"
          size="small"
          :variant="i === 0 ? 'tonal' : 'text'"
          :color="banner.type"
          @click="emit('action', item.action)"
        >
          {{ item.label }}
        </v-btn>
      </div>
    </template>
  </v-alert>
</template>

<script setup>
defineProps({
  // models/port-clients.js accessProblemBanner()
  banner: { type: Object, required: true }
})
const emit = defineEmits(['action'])
</script>
