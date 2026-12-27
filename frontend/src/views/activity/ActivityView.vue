<template>
  <div>
    <v-container fluid class="pa-4">
      <div class="page-header">
        <div class="page-heading">
          <h1 class="page-title">Activity</h1>
          <p class="page-subtitle">
            What happened to your devices lately, newest first. Click a row for details and next steps.
          </p>
        </div>
        <v-btn variant="text" prepend-icon="mdi-refresh" :loading="loading" @click="load">Refresh</v-btn>
      </div>

      <v-card>
        <v-card-title class="d-flex align-center flex-wrap ga-2">
          <v-chip-group v-model="categories" multiple column mandatory>
            <v-chip
              v-for="cat in ACTIVITY_CATEGORIES"
              :key="cat.value"
              :value="cat.value"
              :prepend-icon="cat.icon"
              :title="cat.hint"
              filter
              variant="outlined"
              size="small"
            >
              {{ cat.title }}
            </v-chip>
          </v-chip-group>
          <div class="filter-row">
            <v-text-field
              v-model="search"
              label="Search"
              placeholder="Device, port or alert text"
              title="Device name or IP address, port, and the text of alerts, cloud alarms and checks"
              prepend-inner-icon="mdi-magnify"
              density="compact"
              variant="outlined"
              hide-details
              clearable
              maxlength="100"
              class="filter-field filter-search"
              @update:model-value="onSearch"
            />
            <v-select
              v-model="vendor"
              :items="vendorOptions"
              label="Vendor"
              density="compact"
              variant="outlined"
              hide-details
              clearable
              class="filter-field"
            />
            <v-select
              v-if="showWatchedCategory"
              v-model="watchedCategory"
              :items="watchedCategories"
              label="Watched category"
              density="compact"
              variant="outlined"
              hide-details
              clearable
              class="filter-field"
            />
            <v-select
              v-if="groupOptions.length"
              v-model="groupId"
              :items="groupOptions"
              label="Device group"
              density="compact"
              variant="outlined"
              hide-details
              clearable
              class="filter-field"
            />
            <v-autocomplete
              v-model="deviceId"
              :items="deviceOptions"
              :loading="devicesLoading"
              label="Device"
              density="compact"
              variant="outlined"
              hide-details
              clearable
              class="filter-field"
              @focus="loadDevices"
            />
          </div>
        </v-card-title>
        <v-divider />

        <v-alert v-if="error" type="error" variant="tonal" class="ma-4">{{ error }}</v-alert>

        <div v-if="loading && !items.length" class="text-center pa-8">
          <v-progress-circular indeterminate color="primary" />
        </div>

        <div v-else-if="!items.length && !error" class="text-center pa-8">
          <v-icon size="48" class="mb-2 text-medium-emphasis">mdi-timeline-clock-outline</v-icon>
          <div class="text-body-2 text-medium-emphasis">
            Nothing has happened that these filters show.
          </div>
        </div>

        <v-list v-else lines="two" class="py-0">
          <template v-for="group in groups" :key="group.label">
            <v-list-subheader class="day-heading">{{ group.label }}</v-list-subheader>
            <template v-for="(item, index) in group.items" :key="item.id">
              <ActivityItem :item="item" :active="item.id === openId" @open="open" />
              <v-divider v-if="index < group.items.length - 1" inset />
            </template>
          </template>
        </v-list>

        <v-card-actions v-if="nextBefore" class="justify-center">
          <v-btn variant="text" :loading="loadingMore" prepend-icon="mdi-chevron-down" @click="loadMore">
            Load older
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-container>

    <EventDetailDrawer
      :item-id="openId"
      :ids="itemIds"
      @open="open"
      @step="(id) => open(id, { replace: true })"
      @close="close"
    />
  </div>
</template>

<script setup>
import { ref, computed, watch, onUnmounted } from 'vue'
import { debounce } from 'lodash-es'
import { useRoute, useRouter } from 'vue-router'
import { useDevicesStore } from '@/stores/devices'
import { useGroupsStore } from '@/stores/groups'
import { useActivityFeed } from '@/composables/useActivityFeed'
import { ACTIVITY_CATEGORIES, DEFAULT_ACTIVITY_CATEGORIES, dayLabel } from '@/models/activity'
import { vendorOptions } from '@/models/vendors'
import { WATCHED_CATEGORIES, categoryOptions } from '@/models/watched-devices'
import ActivityItem from '@/components/activity/ActivityItem.vue'
import EventDetailDrawer from '@/components/activity/EventDetailDrawer.vue'
import { useEventDetail } from '@/composables/useEventDetail'

const route = useRoute()
const router = useRouter()
const devicesStore = useDevicesStore()
const groupsStore = useGroupsStore()

const KNOWN = ACTIVITY_CATEGORIES.map((c) => c.value)
const fromQuery = String(route.query.categories || '').split(',').filter((c) => KNOWN.includes(c))
const categories = ref(fromQuery.length ? fromQuery : [...DEFAULT_ACTIVITY_CATEGORIES])
const deviceId = ref(route.query.deviceId || null)
const vendor = ref(route.query.vendor || null)
// Watched devices of one category (printers, cameras...); their changes are the Watched category.
const watchedCategory = ref(WATCHED_CATEGORIES.includes(route.query.watchedCategory) ? route.query.watchedCategory : null)
const watchedCategories = categoryOptions()
if (watchedCategory.value && !categories.value.includes('watched')) categories.value.push('watched')
const showWatchedCategory = computed(() => categories.value.includes('watched'))
watch(watchedCategory, (value) => {
  if (value && !categories.value.includes('watched')) categories.value = [...categories.value, 'watched']
})
// Turning the Watched category off drops the watched-device filter with it.
watch(categories, (value) => {
  if (!value.includes('watched')) watchedCategory.value = null
}, { deep: true })

const groupId = ref(route.query.groupId || null)
const groupOptions = computed(() => groupsStore.sorted.map((g) => ({ title: g.name, value: g.id })))
groupsStore.ensureGroups().then(() => {
  // A link can name a group that was deleted since; without this the feed stays empty.
  if (groupId.value && !groupsStore.byId.has(groupId.value)) groupId.value = null
}).catch(() => { /* the store records the error; the filter stays hidden */ })

// `search` is what is typed, `q` what the feed is asked for.
const q = ref(String(route.query.q || '').trim().slice(0, 100) || null)
const search = ref(q.value)
const onSearch = debounce(() => { q.value = search.value?.trim() || null }, 300)
onUnmounted(() => onSearch.cancel())

const { items, nextBefore, loading, loadingMore, error, load, loadMore } = useActivityFeed({ categories, deviceId, vendor, watchedCategory, groupId, q })

// The detail panel (?item=)
const { openId, open, close } = useEventDetail()
const itemIds = computed(() => items.value.map((i) => i.id))

// Filters live in the URL, so a filtered feed can be linked and survives a reload.
watch([categories, deviceId, vendor, watchedCategory, groupId, q], () => {
  const isDefault = categories.value.length === DEFAULT_ACTIVITY_CATEGORIES.length &&
    DEFAULT_ACTIVITY_CATEGORIES.every((c) => categories.value.includes(c))
  router.replace({
    query: {
      ...route.query,
      categories: isDefault ? undefined : categories.value.join(','),
      deviceId: deviceId.value || undefined,
      vendor: vendor.value || undefined,
      watchedCategory: watchedCategory.value || undefined,
      groupId: groupId.value || undefined,
      q: q.value || undefined,
    },
  })
}, { deep: true })

const groups = computed(() => {
  const out = []
  for (const item of items.value) {
    const label = dayLabel(item.at)
    if (out.at(-1)?.label !== label) out.push({ label, items: [] })
    out.at(-1).items.push(item)
  }
  return out
})

const devicesLoading = ref(false)
async function loadDevices() {
  if (devicesStore.devicesComplete || devicesLoading.value) return
  devicesLoading.value = true
  try { await devicesStore.ensureAllDevices() } catch { /* the store records the error */ }
  devicesLoading.value = false
}
const deviceOptions = computed(() => {
  const options = devicesStore.devices
    .map((d) => ({ title: d.name, value: d.id }))
    .sort((a, b) => a.title.localeCompare(b.title))
  // A device picked from a link shows its name before the list loads.
  const picked = items.value.find((i) => i.device?.id === deviceId.value)?.device
  if (deviceId.value && picked && !options.some((o) => o.value === deviceId.value)) {
    options.unshift({ title: picked.name, value: picked.id })
  }
  return options
})
if (deviceId.value) loadDevices()
</script>

<style scoped>
.filter-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  width: 100%;
}

.filter-field {
  flex: 1 1 180px;
  max-width: 280px;
}

/* Two to a row on a phone, the search box on its own. */
@media (max-width: 599px) {
  .filter-field {
    flex-basis: calc(50% - 4px) !important;
    width: auto !important;
    min-width: 0 !important;
    max-width: none;
  }

  .filter-field.filter-search {
    flex-basis: 100% !important;
  }
}

.day-heading {
  background: rgb(var(--v-theme-surface));
  font-weight: 600;
}
</style>
