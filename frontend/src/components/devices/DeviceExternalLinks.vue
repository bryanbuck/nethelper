<template>
  <!-- "Open in" links from Settings → Monitoring (URL templates filled with this
       device's values). One link: a button; several: a menu. A link whose
       template needs a value this device lacks is shown disabled, saying which. -->
  <ActionButton
    v-if="entries.length === 1"
    color="primary"
    variant="outlined"
    icon="mdi-open-in-new"
    :label="`Open in ${entries[0].label}`"
    :href="entries[0].url || undefined"
    target="_blank"
    rel="noopener noreferrer"
    :disabled="!entries[0].url"
    :title="unavailableText(entries[0])"
  />
  <v-menu v-else-if="entries.length">
    <template #activator="{ props: menuProps }">
      <ActionButton v-bind="menuProps" color="primary" variant="outlined" icon="mdi-open-in-new" label="Open in…" />
    </template>
    <v-list density="compact">
      <v-list-item
        v-for="entry in entries"
        :key="entry.label"
        :href="entry.url || undefined"
        target="_blank"
        rel="noopener noreferrer"
        :disabled="!entry.url"
        :title="entry.label"
        :subtitle="unavailableText(entry)"
        append-icon="mdi-open-in-new"
      />
    </v-list>
  </v-menu>
</template>

<script setup>
import { computed, onMounted } from 'vue'
import ActionButton from '@/components/common/ActionButton.vue'
import { useMonitoringStore } from '@/stores/monitoring'
import { deviceLinksFor } from '@/models/monitoring'

const props = defineProps({
  device: { type: Object, required: true }
})

const monitoring = useMonitoringStore()

const entries = computed(() => deviceLinksFor(monitoring.deviceLinks, props.device))

function unavailableText (entry) {
  if (entry.url) return undefined
  if (entry.missing.length) return `This device has no ${entry.missing.join(' or ')}`
  return 'Not a web address'
}

onMounted(() => {
  monitoring.load().catch(() => {})
})
</script>
