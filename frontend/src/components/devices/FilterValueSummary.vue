<template>
  <!-- A list filter's picked values on one line: as many as fit, then "+N"
       for the rest; every value on hover. -->
  <span ref="root" class="filter-values" :title="items.map((i) => i.title).join(', ')">
    <span
      v-for="(item, i) in shown"
      :key="item.value"
      class="filter-value"
    >
      <v-chip v-if="chips" :color="item.color" size="x-small">{{ item.title }}</v-chip>
      <span v-else class="text-truncate">{{ item.title }}{{ i < shown.length - 1 ? ',' : '' }}</span>
    </span>
    <span v-if="hidden" class="filter-values-more text-caption text-medium-emphasis">+{{ hidden }}</span>

    <!-- Every value at its natural width, out of sight, to decide how many fit -->
    <span ref="measure" class="filter-values-measure" aria-hidden="true">
      <span v-for="(item, i) in items" :key="item.value" class="filter-value">
        <v-chip v-if="chips" :color="item.color" size="x-small">{{ item.title }}</v-chip>
        <span v-else>{{ item.title }}{{ i < items.length - 1 ? ',' : '' }}</span>
      </span>
      <span class="filter-values-more text-caption">+{{ items.length }}</span>
    </span>
  </span>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fitCount } from '@/utils/fit-count'

const props = defineProps({
  // [{ value, title, color? }]
  items: { type: Array, required: true },
  // Show values as chips (in `color`) instead of comma-separated text
  chips: { type: Boolean, default: false }
})

const GAP = 4 // keep in step with .filter-values gap

const root = ref(null)
const measure = ref(null)
const count = ref(1)

const shown = computed(() => props.items.slice(0, Math.max(1, count.value)))
const hidden = computed(() => props.items.length - shown.value.length)

const fit = () => {
  if (!root.value || !measure.value) return
  const kids = [...measure.value.children]
  const more = kids.pop()?.getBoundingClientRect().width || 0
  const widths = kids.map((k) => k.getBoundingClientRect().width)
  count.value = fitCount(widths, more, GAP, root.value.getBoundingClientRect().width)
}

let observer = null
onMounted(() => {
  fit()
  if (typeof ResizeObserver === 'undefined') return
  // The field's width, and the values' (fonts load late)
  observer = new ResizeObserver(() => fit())
  observer.observe(root.value)
  observer.observe(measure.value)
})
onBeforeUnmount(() => observer?.disconnect())

watch(() => props.items.map((i) => i.title).join('\n'), () => nextTick(fit))
</script>

<style scoped>
.filter-values {
  position: relative;
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 4px;
  width: 100%;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

/* Only the first value ever needs to shrink (when nothing else fits) */
.filter-value {
  display: inline-flex;
  flex: 0 1 auto;
  min-width: 0;
}

.filter-values-more {
  flex: none;
}

.filter-values-measure {
  position: absolute;
  top: 0;
  left: 0;
  display: flex;
  gap: 4px;
  visibility: hidden;
  pointer-events: none;
}

.filter-values-measure .filter-value {
  flex: none;
}
</style>
