<template>
  <!-- With actions, the whole card is the link (the button just labels it) -->
  <v-card 
    class="stats-card" 
    :color="color" 
    :variant="variant"
    elevation="2"
    :link="showActions"
    @click="showActions && $emit('action-click')"
  >
    <!-- On a filled card everything inherits one readable color (contentStyle) -->
    <v-card-text class="stats-body" :style="contentStyle">
      <div class="d-flex align-center ga-2">
        <div class="stats-heading">
          <span class="text-h5 font-weight-bold stats-value" :class="valueColor">{{ formattedValue }}</span>
          <span class="text-body-2" :class="filled ? 'stats-secondary' : 'text-medium-emphasis'">{{ title }}</span>
        </div>
        <v-spacer />
        <v-icon class="stats-icon" :color="filled ? undefined : iconColor" size="28" :icon="icon" />
      </div>
      <div class="stats-foot">
        <div v-if="trend" class="d-flex align-center" :class="{ 'stats-secondary': filled }">
          <v-icon :color="filled ? undefined : trendColor" size="small" class="mr-1">
            {{ trendIcon }}
          </v-icon>
          <span class="text-caption font-weight-medium" :class="filled ? undefined : trendColor">
            {{ trendValue }}{{ trendSuffix }} {{ trendLabel }}
          </span>
        </div>
        <v-btn
          v-if="showActions"
          class="stats-action"
          variant="text"
          size="x-small"
          append-icon="mdi-arrow-right"
          :color="filled ? 'inherit' : color"
        >
          View Details
        </v-btn>
      </div>
    </v-card-text>
  </v-card>
</template>

<script setup>
import { computed } from 'vue'
import { useTheme } from 'vuetify'
import { readableOn } from '@/utils/contrast'

const props = defineProps({
  title: {
    type: String,
    required: true
  },
  value: {
    type: [Number, String],
    required: true
  },
  icon: {
    type: String,
    default: 'mdi-chart-line'
  },
  color: {
    type: String,
    default: 'primary'
  },
  variant: {
    type: String,
    default: 'elevated'
  },
  trend: {
    type: String,
    default: 'neutral',
    validator: value => ['up', 'down', 'neutral'].includes(value)
  },
  trendValue: {
    type: [Number, String],
    default: 0
  },
  trendSuffix: {
    type: String,
    default: '%'
  },
  trendLabel: {
    type: String,
    default: 'since the last refresh'
  },
  showActions: {
    type: Boolean,
    default: false
  },
  loading: {
    type: Boolean,
    default: false
  }
})

defineEmits(['action-click'])

const theme = useTheme()

// Elevated/flat cards are filled with `color`. Their text must follow the
// fill, not the page: black or white, whichever reads better on this theme's
// fill (the themes' on-* colors and the page text don't, e.g. dark text on
// Classic's blue, white on Dark's yellow).
const filled = computed(() => ['elevated', 'flat'].includes(props.variant))
const contentStyle = computed(() => {
  const fill = filled.value && theme.current.value.colors[props.color]
  return fill ? { color: readableOn(fill) } : undefined
})

const formattedValue = computed(() => {
  if (props.loading) return '...';
  if (typeof props.value === 'number') {
    return props.value.toLocaleString();
  }
  return props.value;
});

const trendIcon = computed(() => {
  switch (props.trend) {
    case 'up': return 'mdi-trending-up'
    case 'down': return 'mdi-trending-down'
    case 'neutral': return 'mdi-trending-neutral'
    default: return 'mdi-minus'
  }
})

const trendColor = computed(() => {
  switch (props.trend) {
    case 'up': return 'text-success'
    case 'down': return 'text-error'
    case 'neutral': return 'text-warning'
    default: return 'text-medium-emphasis'
  }
})

const valueColor = computed(() => {
  if (filled.value) return props.loading ? 'stats-secondary' : undefined
  return props.loading ? 'text-medium-emphasis' : 'text-high-emphasis'
})

const iconColor = computed(() => {
  return props.variant === 'tonal' ? props.color : 'medium-emphasis'
})
</script>

<style scoped>
.stats-card {
  transition: all 0.3s ease;
}

.stats-card:hover {
  transform: translateY(-2px);
}

.stats-body {
  padding: 8px 12px;
}

.stats-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 8px;
  min-width: 0;
}

.stats-value {
  line-height: 1.2;
}

/* What changed on the left, the link on the right; wraps when both don't fit */
.stats-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0 8px;
}

.stats-foot .text-caption {
  letter-spacing: normal !important;
}

.stats-action {
  margin-inline: auto -8px;
  letter-spacing: normal;
  text-transform: none;
}

.stats-icon {
  opacity: 0.7;
}

/* Phones show two cards per row: drop the icon. */
@media (max-width: 599.98px) {
  .stats-icon {
    display: none;
  }
}

/* Secondary text on a fill: the fill's text color, slightly lighter
   (theme.spec.js checks it stays at least 4.5:1) */
.stats-secondary {
  opacity: 0.92;
}
</style>