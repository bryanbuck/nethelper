<template>
  <v-card class="mb-4">
    <v-card-title class="d-flex flex-wrap align-center ga-2">
      <span class="text-subtitle-1 font-weight-medium">{{ table.title }}</span>
      <v-spacer />
      <v-btn v-if="table.rows.length" variant="text" size="small" prepend-icon="mdi-download" @click="$emit('export', table)">CSV</v-btn>
    </v-card-title>
    <v-card-subtitle v-if="table.note" class="wrap-note">{{ table.note }}</v-card-subtitle>
    <v-card-text v-if="!table.rows.length" class="text-medium-emphasis">{{ table.empty || 'Nothing to show.' }}</v-card-text>
    <v-data-table
      v-else
      :headers="shownHeaders"
      :items="items"
      :items-per-page="PAGE"
      :hide-default-footer="items.length <= PAGE"
      density="comfortable"
    >
      <template v-for="c in table.columns" :key="c.key" #[`item.${c.key}`]="{ item }">
        <template v-if="c.kind === 'device'">
          <router-link v-if="item.row[c.key].id" :to="`/devices/${item.row[c.key].id}`" class="text-primary text-decoration-none">{{ item.row[c.key].name }}</router-link>
          <span v-else>{{ item.row[c.key].name }} <span class="text-medium-emphasis">(removed)</span></span>
        </template>
        <ShareBar v-else-if="c.kind === 'shares'" :shares="item.row[c.key]" />
        <template v-else>{{ formatValue(item.row[c.key], c.kind) }}</template>
      </template>
    </v-data-table>
  </v-card>
</template>

<script setup>
import { computed } from 'vue'
import ShareBar from '@/components/reports/ShareBar.vue'
import { usePhoneColumns } from '@/composables/usePhoneColumns'
import { formatValue, sortValue } from '@/models/reports'

const props = defineProps({ table: { type: Object, required: true } })
defineEmits(['export'])

const PAGE = 25
const RIGHT = ['number', 'percent', 'duration']
const headers = computed(() => props.table.columns.map((c) => ({
  key: c.key,
  title: c.label,
  align: RIGHT.includes(c.kind) ? 'end' : 'start',
  ...(c.kind !== 'text' && { cellProps: { class: 'text-no-wrap' } })
})))
// The first columns say what the row is and its main figure.
const shownHeaders = usePhoneColumns(headers, props.table.columns.filter((c) => c.kind !== 'shares').slice(0, 5).map((c) => c.key))
// Sortable values under the column keys; the row itself is what gets drawn.
const items = computed(() => props.table.rows.map((row) => ({
  row,
  ...Object.fromEntries(props.table.columns.map((c) => [c.key, sortValue(row[c.key], c.kind)]))
})))
</script>

<style scoped>
.wrap-note {
  white-space: normal;
}
</style>
