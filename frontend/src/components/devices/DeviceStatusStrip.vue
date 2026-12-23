<template>
  <!-- Fleet-wide counts on one slim line; a click filters the list by that status -->
  <div class="status-strip" role="group" aria-label="Filter by status">
    <v-card
      v-for="item in items"
      :key="item.key"
      :variant="item.active ? 'flat' : 'tonal'"
      :color="item.color"
      class="status-tile"
      link
      :aria-pressed="item.active"
      @click="$emit('select', item.status)"
    >
      <v-icon class="status-tile-icon" size="18" :icon="item.active ? 'mdi-filter' : item.icon" />
      <span class="status-tile-count">{{ item.count }}</span>
      <span class="status-tile-label">{{ item.label }}</span>
    </v-card>
  </div>
</template>

<script setup>
defineProps({
  // [{ key, status (null: every device), label, count, color, icon, active }]
  items: { type: Array, required: true },
})
defineEmits(['select'])
</script>

<style scoped>
.status-strip {
  display: flex;
  flex: 1 1 600px;
  gap: 8px;
  min-width: 0;
  container-type: inline-size;
}

.status-tile {
  display: flex;
  flex: 1 1 0;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  height: 40px;
  padding: 0 8px;
  white-space: nowrap;
}

.status-tile-count {
  font-size: 1.125rem;
  font-weight: 700;
}

.status-tile-label {
  font-size: 0.875rem;
}

/* By the strip's own width, so five four-digit counts still fit side by side:
   first without icons, then the count over its label */
@container (max-width: 819.98px) {
  .status-tile-icon {
    display: none;
  }
}

@container (max-width: 699.98px) {
  .status-tile {
    flex-direction: column;
    gap: 0;
    height: 44px;
    padding: 0 2px;
  }

  .status-tile-count {
    font-size: 1rem;
    line-height: 1.25rem;
  }

  .status-tile-label {
    font-size: 0.75rem;
    line-height: 1rem;
  }
}

@media (max-width: 599.98px) {
  .status-strip {
    flex-basis: 100%;
    gap: 6px;
  }
}
</style>
