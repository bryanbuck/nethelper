<template>
  <BaseEdge
    :id="id"
    :path="path[0]"
    :label="label"
    :label-x="path[1]"
    :label-y="path[2] + data.labelShift"
    label-show-bg
    :label-bg-padding="labelBgPadding"
    :label-bg-border-radius="labelBgBorderRadius"
  />
</template>

<script setup>
/**
 * A line to a cloud on the 2D map. Several uplinks of one gateway run side by
 * side (`data.shift`, `data.labelShift` in pixels), so one that is down never
 * covers one that is up.
 */
import { computed } from 'vue'
import { BaseEdge, getBezierPath } from '@vue-flow/core'

defineOptions({ inheritAttrs: false })

const props = defineProps({
  id: { type: String, required: true },
  sourceX: { type: Number, required: true },
  sourceY: { type: Number, required: true },
  targetX: { type: Number, required: true },
  targetY: { type: Number, required: true },
  sourcePosition: { type: String, default: 'bottom' },
  targetPosition: { type: String, default: 'top' },
  label: { type: String, default: '' },
  labelBgPadding: { type: Array, default: () => [4, 2] },
  labelBgBorderRadius: { type: Number, default: 4 },
  data: { type: Object, required: true }
})

const path = computed(() => getBezierPath({
  sourceX: props.sourceX + props.data.shift,
  sourceY: props.sourceY,
  sourcePosition: props.sourcePosition,
  targetX: props.targetX + props.data.shift,
  targetY: props.targetY,
  targetPosition: props.targetPosition
}))
</script>
