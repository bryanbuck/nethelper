<template>
  <!-- Acknowledge the selected offline devices, or take it back (Devices and Watched selection bars) -->
  <v-menu>
    <template #activator="{ props: menuProps }">
      <v-btn
        v-bind="menuProps"
        variant="outlined"
        size="small"
        prepend-icon="mdi-check-circle-outline"
        append-icon="mdi-menu-down"
        :loading="ackBusy"
      >
        Acknowledge
      </v-btn>
    </template>
    <v-list density="compact">
      <v-list-item
        prepend-icon="mdi-check-circle-outline"
        title="Acknowledge offline devices"
        subtitle="Grey instead of red until they are back"
        @click="run(true)"
      />
      <v-list-item
        prepend-icon="mdi-undo-variant"
        title="Remove acknowledgement"
        subtitle="Their offline alerts are open again"
        @click="run(false)"
      />
    </v-list>
  </v-menu>
</template>

<script setup>
import { useOfflineAck } from '@/composables/useOfflineAck'

const props = defineProps({
  deviceIds: { type: Array, required: true }
})
const emit = defineEmits(['done'])

const { ackBusy, setAcknowledged } = useOfflineAck()
async function run(acknowledged) {
  if (await setAcknowledged([...props.deviceIds], acknowledged)) emit('done')
}
</script>
