<template>
  <v-dialog :model-value="modelValue" max-width="520" @update:model-value="emit('update:modelValue', $event)">
    <v-card :title="cloudId ? 'Edit cloud' : 'Add a cloud'" subtitle="A network no device reports: an ISP, MPLS, a partner">
      <v-card-text class="d-flex flex-column ga-3">
        <v-text-field v-model="name" label="Name" density="compact" variant="outlined" hide-details autofocus maxlength="80" />
        <v-select v-model="kind" :items="kinds" label="Kind" density="compact" variant="outlined" hide-details />
        <v-autocomplete
          v-model="picked"
          :items="choices"
          label="Connects to"
          density="compact"
          variant="outlined"
          multiple
          chips
          closable-chips
          hide-details
        />
        <v-text-field
          v-for="node in picked"
          :key="node"
          v-model="labels[node]"
          :label="`Line to ${titleOf(node)} (optional label)`"
          placeholder="Circuit, port or provider"
          density="compact"
          variant="outlined"
          hide-details
          maxlength="60"
        />
      </v-card-text>
      <v-card-actions>
        <v-btn v-if="cloudId" color="error" variant="text" :disabled="busy" @click="confirming ? remove() : (confirming = true)">
          {{ confirming ? 'Delete it for everyone?' : 'Delete' }}
        </v-btn>
        <v-spacer />
        <v-btn variant="text" @click="emit('update:modelValue', false)">Cancel</v-btn>
        <v-btn color="primary" variant="flat" :loading="busy" :disabled="!name.trim() || !picked.length" @click="save">Save</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup>
/** Adds, edits or deletes a cloud drawn on the Network Map by hand. */
import { computed, ref, watch } from 'vue'
import { useTopologyStore } from '@/stores/topology'
import { useNotificationsStore } from '@/stores/notifications'
import { CloudKindInfo, DRAWN_KINDS } from '@/models/topology-beyond'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  // The cloud node being edited, or null for a new one starting at `from`.
  cloud: { type: Object, default: null },
  from: { type: String, default: null },
  items: { type: Array, default: () => [] }
})
const emit = defineEmits(['update:modelValue', 'saved', 'deleted'])

const store = useTopologyStore()
const notifications = useNotificationsStore()
const name = ref('')
const kind = ref('internet')
const picked = ref([])
const labels = ref({})
const busy = ref(false)
const confirming = ref(false)

const kinds = DRAWN_KINDS.map((value) => ({ value, title: CloudKindInfo[value].label }))
const cloudId = computed(() => props.cloud?.data.cloudId || null)
// A line may lead to a device another site's map shows, or one that is gone.
const choices = computed(() => {
  const known = new Set(props.items.map((i) => i.value))
  return [...props.items, ...picked.value.filter((p) => !known.has(p)).map((value) => ({ value, title: 'Not on this map' }))]
})
const titleOf = (node) => choices.value.find((c) => c.value === node)?.title || node

watch(() => props.modelValue, (open) => {
  if (!open) return
  const links = props.cloud?.data.links || (props.from ? [{ node: props.from }] : [])
  name.value = props.cloud?.data.name || ''
  kind.value = props.cloud?.data.cloud || 'internet'
  picked.value = links.map((l) => l.node)
  labels.value = Object.fromEntries(links.map((l) => [l.node, l.label || '']))
  confirming.value = false
}, { immediate: true })

async function run(action, event, failed) {
  busy.value = true
  try {
    await action()
    emit(event)
    emit('update:modelValue', false)
  } catch (error) {
    notifications.showError(error.userMessage || failed)
  } finally {
    busy.value = false
  }
}

const save = () => run(() => store.saveCloud(cloudId.value, {
  name: name.value.trim(),
  kind: kind.value,
  links: picked.value.map((node) => ({ node, label: labels.value[node]?.trim() || null }))
}), 'saved', 'Failed to save the cloud')

const remove = () => run(() => store.deleteCloud(cloudId.value), 'deleted', 'Failed to delete the cloud')
</script>
