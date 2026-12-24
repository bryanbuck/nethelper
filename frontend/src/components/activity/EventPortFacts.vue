<template>
  <!-- What Port Identity last read of one switch port (event detail panel) -->
  <div class="text-body-2">
    <div v-if="!facts.known" class="text-medium-emphasis">NetHelper has read nothing about this port.</div>
    <template v-else>
      <div v-for="line in lines" :key="line">{{ line }}</div>
      <div v-for="(n, i) in facts.neighbors" :key="`n${i}`">
        Neighbor:
        <router-link v-if="n.device" :to="`/devices/${n.device.id}`" class="port-fact-link">{{ n.name }}</router-link>
        <span v-else>{{ n.name }}</span><span v-if="n.port" class="text-medium-emphasis"> port {{ n.port }}</span>
      </div>
      <div v-if="poe || stp" class="d-flex flex-wrap ga-1 my-1">
        <v-chip v-for="chip in [poe, stp].filter(Boolean)" :key="chip.label" size="x-small" variant="tonal" :color="chip.color" :prepend-icon="chip.icon" :title="chip.title">{{ chip.label }}</v-chip>
      </div>
      <template v-if="clients && !facts.uplink">
        <div v-for="client in shownClients" :key="client.mac">
          <router-link v-if="client.watched" :to="`/devices/${client.watched.id}`" class="port-fact-link">{{ client.line.name }}</router-link>
          <span v-else class="font-weight-medium">{{ client.line.name }}</span>
          <span class="text-medium-emphasis ml-1">{{ client.line.detail }}</span>
        </div>
        <div v-if="!shownClients.length" class="text-medium-emphasis">No device seen on it.</div>
        <div v-if="facts.clientCount > shownClients.length" class="text-caption text-medium-emphasis">{{ facts.clientCount }} devices on the port</div>
      </template>
      <div v-if="facts.readAt" class="text-caption text-medium-emphasis">As read {{ timeAgo(facts.readAt) }}</div>
    </template>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { timeAgo } from '@/models/activity'
import { clientLine, portLines } from '@/models/event-detail'
import { poeChip, stpChip } from '@/models/port-clients'

const props = defineProps({
  facts: { type: Object, required: true },
  // List the devices seen on the port
  clients: { type: Boolean, default: true }
})

const lines = computed(() => portLines(props.facts))
const poe = computed(() => poeChip(props.facts.poe))
const stp = computed(() => stpChip(props.facts.stp))
const shownClients = computed(() => (props.facts.clients || []).map((c) => ({ ...c, line: clientLine(c) })))
</script>

<style scoped>
.port-fact-link {
  color: rgb(var(--v-theme-primary-text));
  font-weight: 500;
  text-decoration: none;
}

.port-fact-link:hover {
  text-decoration: underline;
}
</style>
