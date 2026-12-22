<template>
  <!-- One period split into the time spent in each status -->
  <div class="share-bar" role="img" :aria-label="text || 'No time in this period'" :title="text">
    <span v-for="p in parts" :key="p.key" class="part" :class="`part-${p.key}`" :style="{ flexGrow: p.percent }" />
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { shareParts, shareSummary } from '@/models/reports'

const props = defineProps({ shares: { type: Object, default: null } })

const parts = computed(() => shareParts(props.shares))
const text = computed(() => shareSummary(props.shares).join('\n'))
</script>

<style scoped>
.share-bar {
  display: flex;
  gap: 2px;
  width: 120px;
  height: 8px;
  overflow: hidden;
  border-radius: 4px;
}

/* A sliver stays visible: a short outage is what the reader is looking for */
.part {
  flex: 0 1 0;
  min-width: 3px;
}

.part-online { background: rgb(var(--v-theme-success)); }
.part-warning { background: rgb(var(--v-theme-warning)); }
.part-offline { background: rgb(var(--v-theme-error)); }
.part-maintenance { background: rgb(var(--v-theme-info)); }
.part-notMeasured { background: rgba(var(--v-theme-on-surface), 0.16); }
</style>
