<template>
  <v-card variant="outlined">
    <v-card-title class="d-flex flex-wrap align-center ga-2">
      <v-icon>mdi-timeline-clock-outline</v-icon>
      <span>History</span>
      <v-spacer />
      <v-btn-toggle :model-value="range" density="compact" variant="outlined" divided @update:model-value="selectRange">
        <v-btn v-for="r in HISTORY_RANGES" :key="r.value" :value="r.value" size="small">{{ xs ? r.short : r.label }}</v-btn>
      </v-btn-toggle>
      <!-- On a phone the presets fill the row; Refresh joins the zoom controls -->
      <v-btn v-if="!xs || !history" icon="mdi-refresh" variant="text" size="small" :loading="loading" aria-label="Refresh" @click="load()" />
    </v-card-title>

    <v-card-subtitle class="pb-2 history-subtitle">
      How each point of view saw this device. Ping states are recorded since 22 Oct 2026, and events are kept
      for a limited time, so earlier time shows as no data. Response time is kept per hour.
    </v-card-subtitle>

    <v-card-text>
      <v-alert v-if="error" type="error" variant="tonal" class="mb-4">{{ error }}</v-alert>

      <!-- Zoom and scroll -->
      <div v-if="history && view" class="d-flex flex-wrap align-center ga-1 mb-1">
        <v-btn
          icon="mdi-chevron-left" variant="text" size="small" aria-label="Earlier" title="Earlier"
          :disabled="!canPanBack" @click="panBy(-0.5)"
        />
        <v-btn
          icon="mdi-magnify-minus-outline" variant="text" size="small" aria-label="Zoom out" title="Zoom out"
          :disabled="!canZoomOut" @click="zoomBy(2)"
        />
        <v-btn
          icon="mdi-magnify-plus-outline" variant="text" size="small" aria-label="Zoom in" title="Zoom in"
          :disabled="!canZoomIn" @click="zoomBy(0.5)"
        />
        <v-btn
          icon="mdi-chevron-right" variant="text" size="small" aria-label="Later" title="Later"
          :disabled="!canPanForward" @click="panBy(0.5)"
        />
        <v-btn v-if="!range" size="small" variant="text" prepend-icon="mdi-page-last" @click="backToNow">Now</v-btn>
        <v-btn v-if="xs" icon="mdi-refresh" variant="text" size="small" :loading="loading" aria-label="Refresh" @click="load()" />
        <span class="text-body-2 ml-1">{{ windowText }}</span>
        <v-spacer />
        <span class="text-caption text-medium-emphasis">{{ xs ? 'Pinch to zoom, drag to scroll' : 'Ctrl + scroll or pinch to zoom, drag to scroll' }}</span>
      </div>

      <div
        v-if="history"
        ref="chart"
        class="history-chart"
        :class="dragging && 'dragging'"
        tabindex="0"
        aria-label="Status timeline. Plus and minus zoom, arrow keys scroll."
        @mouseleave="hover = null"
        @wheel="onWheel"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @click.capture="onClickCapture"
        @keydown="onKey"
      >
        <!-- One row per lane; markers span every row -->
        <template v-for="lane in history.lanes" :key="lane.key">
          <div class="history-row">
            <div class="history-label" :title="laneLabel(lane)">
              <v-icon size="small" :icon="laneIcon(lane)" class="mr-1" />
              {{ laneLabel(lane) }}
              <div v-if="lane.decides" class="text-caption text-medium-emphasis">decides status</div>
            </div>
            <div class="history-track">
              <div
                v-for="(seg, i) in visible(lane.segments)"
                :key="i"
                class="history-segment"
                :class="[lane.kind === 'check' ? checkLaneClass(seg.state) : `state-${seg.state}`, (lane.key === 'combined' || lane.key === 'status') && 'combined']"
                :style="span(seg.from, seg.to)"
                @mousemove="showTip($event, segmentLines(lane, seg))"
              />
            </div>
          </div>
          <!-- A check's latency per hour, drawn like the Response time lane -->
          <div v-if="checkStrips[lane.key]" class="history-row">
            <div class="history-label text-medium-emphasis" :title="`${laneLabel(lane)}: latency, up to ${checkStrips[lane.key].scale} ms`">
              <!-- One short line on a phone, where the label column is 90px -->
              <div v-if="xs" class="pl-2 text-caption">≤ {{ checkStrips[lane.key].scale }} ms</div>
              <template v-else>
                <div class="pl-6">latency</div>
                <div class="pl-6 text-caption">up to {{ checkStrips[lane.key].scale }} ms</div>
              </template>
            </div>
            <div class="history-track rtt-track check-latency-track">
              <div
                v-for="p in checkStrips[lane.key].columns"
                :key="p.point.at"
                class="rtt-column"
                :class="`rtt-${p.col.state}`"
                :style="span(p.point.at, new Date(p.point.at).getTime() + p.point.spanMs)"
                @mousemove="showTip($event, checkLatencyTip(lane, p.point))"
              >
                <div v-if="p.col.band" class="rtt-band" :style="{ bottom: `${p.col.band.bottom}%`, height: `${p.col.band.height}%` }" />
                <div v-if="p.col.avg != null" class="rtt-avg" :style="{ bottom: `${p.col.avg}%` }" />
                <div v-if="p.col.clipped" class="rtt-clipped" />
              </div>
            </div>
          </div>
        </template>

        <!-- Response time per hour (min-max band, average tick) and loss, from the hourly ping history -->
        <div v-if="hasResponseTime" class="history-row">
          <div class="history-label">
            <v-icon size="small" icon="mdi-timer-outline" class="mr-1" />
            Response time
            <div class="text-caption text-medium-emphasis">up to {{ rttScaleMs }} ms</div>
            <div v-if="rttBucketHours > 1" class="text-caption text-medium-emphasis">{{ rttBucketHours }} h columns</div>
          </div>
          <div class="history-track rtt-track">
            <div
              v-for="p in visibleRtt"
              :key="p.point.at"
              class="rtt-column"
              :class="`rtt-${p.col.state}`"
              :style="span(p.point.at, new Date(p.point.at).getTime() + p.point.spanMs)"
              @mousemove="showTip($event, rttTipLines(p.point))"
            >
              <div v-if="p.col.band" class="rtt-band" :style="{ bottom: `${p.col.band.bottom}%`, height: `${p.col.band.height}%` }" />
              <div v-if="p.col.avg != null" class="rtt-avg" :style="{ bottom: `${p.col.avg}%` }" />
              <div v-if="p.col.clipped" class="rtt-clipped" />
            </div>
          </div>
        </div>

        <!-- Config: backups as points, a detected change as the window it happened in -->
        <div class="history-row">
          <div class="history-label">
            <v-icon size="small" icon="mdi-file-cog-outline" class="mr-1" />
            Config
          </div>
          <div class="history-track config-track">
            <div
              v-for="m in visibleChangeWindows"
              :key="`w-${m.id}`"
              class="history-change-window"
              :class="canCompare(m) && 'clickable'"
              :style="span(m.changedSince, m.at)"
              v-bind="canCompare(m) ? { role: 'button', tabindex: 0, 'aria-label': `Show what changed by ${fmt(m.at)}` } : {}"
              @mousemove="showTip($event, changeWindowLines(m))"
              @click="compare(m)"
              @keydown.enter="compare(m)"
            />
          </div>
        </div>

        <div class="history-axis">
          <div class="history-label" />
          <div ref="axisTrack" class="history-track axis-track">
            <span
              v-for="tick in ticks"
              :key="tick.t"
              class="history-tick"
              :class="tick.pct < 4 ? 'edge-start' : tick.pct > 96 ? 'edge-end' : ''"
              :style="{ left: `${tick.pct}%` }"
            >
              {{ tick.label }}
            </span>
          </div>
        </div>

        <!-- Point-in-time markers across all lanes -->
        <div class="history-markers">
          <div class="history-label" />
          <div class="history-track marker-track">
            <div
              v-for="(m, i) in visibleMarkers"
              :key="i"
              class="history-marker"
              :class="[markerClass(m), canCompare(m) && 'clickable']"
              :style="{ left: `${pct(m.at)}%` }"
              @mousemove="showTip($event, markerLines(m))"
              @click="compare(m)"
            >
              <v-icon size="x-small" class="history-marker-icon" :icon="markerIcon(m)" />
            </div>
          </div>
        </div>
      </div>

      <div v-else-if="loading" class="text-center py-8">
        <v-progress-circular indeterminate color="primary" />
      </div>

      <!-- Legend -->
      <div v-if="history" class="d-flex flex-wrap align-center ga-4 mt-4 text-caption text-medium-emphasis">
        <span class="legend"><i class="swatch state-online" /> Online</span>
        <span class="legend"><i class="swatch state-offline" /> Offline</span>
        <span v-if="hasCombined" class="legend"><i class="swatch state-warning" /> They disagree</span>
        <span v-if="hasCheckLane" class="legend"><i class="swatch state-warning" /> Check degraded</span>
        <span v-if="hasPausedCheck" class="legend"><i class="swatch state-removed" /> Check paused</span>
        <span v-if="hasRemoved" class="legend"><i class="swatch state-removed" /> Removed from the cloud</span>
        <span class="legend"><i class="swatch state-unknown" /> No data</span>
        <template v-if="hasResponseTime">
          <span class="legend"><i class="swatch rtt-band-swatch" /> {{ rttBucketHours > 1 ? `Response time, range of hourly averages per ${rttBucketHours} h` : 'Response time, min to max' }}</span>
          <span class="legend"><i class="swatch rtt-loss-swatch" /> Some pings lost</span>
        </template>
        <span class="legend"><i class="line backup" /> Backup</span>
        <span class="legend"><i class="line backup-changed" /> Backup found a change</span>
        <span class="legend"><i class="swatch change-window" /> Config changed in here</span>
        <span class="legend"><i class="line restart" /> Restart</span>
      </div>

      <!-- Totals for the time shown -->
      <div v-if="totals.length" class="d-flex flex-wrap ga-2 mt-4">
        <v-chip v-for="t in totals" :key="t.label" size="small" variant="tonal" :color="t.color">
          {{ t.label }}: {{ t.value }}
        </v-chip>
      </div>

      <!-- Config changes in the time shown, newest first; Compare opens the diff -->
      <div v-if="visibleChangeWindows.length" class="mt-4">
        <div class="text-subtitle-2 mb-1">Config changes</div>
        <v-list density="compact" class="py-0 wrap-lines">
          <v-list-item
            v-for="m in [...visibleChangeWindows].reverse()"
            :key="`c-${m.id}`"
            prepend-icon="mdi-file-document-edit"
            :title="`Changed between ${fmtFull(m.changedSince)} and ${fmtFull(m.at)}`"
            :subtitle="`Found by a ${m.trigger === 'manual' ? 'manual' : 'scheduled'} backup`"
          >
            <template v-if="canManage" #append>
              <v-btn size="small" variant="text" prepend-icon="mdi-file-compare" @click="compare(m)">Compare</v-btn>
            </template>
          </v-list-item>
        </v-list>
      </div>
    </v-card-text>

    <BackupCompareDialog ref="compareDialog" @error="notifications.showError($event)" />

    <div
      v-if="hover"
      class="history-tooltip"
      :style="tooltipStyle"
    >
      <div v-for="(line, i) in hover.lines" :key="i" :class="i === 0 && 'font-weight-medium'">{{ line }}</div>
    </div>
  </v-card>
</template>

<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useDisplay } from 'vuetify'
import { format, formatDistanceStrict, isSameDay } from 'date-fns'
import deviceService from '@/services/device.service'
import { useWebSocket } from '@/composables/useWebSocket'
import { useAuthStore } from '@/stores/auth'
import { useBackupsStore } from '@/stores/backups'
import { useNotificationsStore } from '@/stores/notifications'
import BackupCompareDialog from '@/components/backups/BackupCompareDialog.vue'
import {
  HISTORY_RANGES, DAY_MS, MIN_SPAN_MS, MAX_SPAN_MS, MAX_BACK_MS,
  clampView, zoomView, panView, endsNow, presetFor, covers, fetchWindow, niceTicks,
} from '@/models/history-view'
import { HOUR_MS, rttScale, rttColumn, rttLines, rttTotals, rttBucketMs, rttGroup, msText } from '@/models/ping-history'
import { checkLaneClass, checkLatencyPoint, checkLatencyLines, checkSegmentLines, checkTypeInfo } from '@/models/checks'

const props = defineProps({
  device: { type: Object, required: true }
})

// HISTORY_RANGES' `short` labels on a phone, so the toggle fits beside the title.
const LANE_ICONS = { ping: 'mdi-lan-connect', cloud: 'mdi-cloud-outline', combined: 'mdi-set-center', check: 'mdi-heart-pulse', status: 'mdi-set-center' }
const CHECK_STATE_LABELS = { online: 'Up (online)', warning: 'Degraded (warning)', offline: 'Down (offline)' }
const STATE_LABELS = {
  online: 'Online', offline: 'Offline', warning: 'Warning', maintenance: 'Maintenance', removed: 'Not in this cloud any more', unknown: 'No data'
}

const range = ref('24h')
const history = ref(null)
const loading = ref(false)
const error = ref(null)
const hover = ref(null)
const { xs, width: viewportWidth } = useDisplay()
// Beside the pointer, but never past the right edge (a tap near it on a phone).
const tooltipStyle = computed(() => hover.value && {
  left: `${Math.max(8, Math.min(hover.value.x + 12, viewportWidth.value - 328))}px`,
  top: `${hover.value.y + 12}px`
})

// The range the shown history was loaded for (null: a zoomed or scrolled
// window loaded with from/to).
const loadedRange = ref(range.value)
const lastLoaded = ref(0)

// What the lanes show, in epoch ms: a preset's window ending now (`range` set,
// kept current by reloads), or wherever zoom and scroll put it (`range` null).
// The loaded data (`history.from`/`to`) may be wider than the view: zooming in
// needs no request, and scrolling fetches only past the data's edges.
const view = ref(null)

// Only the newest request's reply is shown: switching 30 days → 24 h quickly
// (or a socket reload racing a range change) must not draw the slower reply.
let requestSeq = 0
let pending = null // the window the request in flight asks for
const load = async () => {
  const seq = ++requestSeq
  const requested = range.value
  const params = requested || !view.value ? { range: requested || '24h' } : fetchWindow(view.value, Date.now())
  pending = params.from ? params : null
  loading.value = true
  error.value = null
  try {
    const data = await deviceService.getDeviceHistory(props.device.id, params)
    if (seq !== requestSeq) return
    history.value = data
    loadedRange.value = requested
    if (requested || !view.value) view.value = { from: new Date(data.from).getTime(), to: new Date(data.to).getTime() }
    lastLoaded.value = Date.now()
  } catch (err) {
    if (seq === requestSeq) error.value = err.userMessage || err.message || 'Failed to load history'
  } finally {
    if (seq === requestSeq) {
      loading.value = false
      pending = null
    }
  }
}

const selectRange = (value) => {
  // Clicking the selected preset deselects it in v-btn-toggle; keep it.
  if (value) range.value = value
}
watch(range, (value) => { if (value) load() })
watch(() => props.device.id, () => {
  if (range.value) load()
  else range.value = '24h'
})
onMounted(load)

// The window ends at load time, so reload every few minutes while the page is
// visible (and on return to a tab hidden that long) to keep "now" at the right
// edge. A zoomed or scrolled view stays where it was put.
const REFRESH_MS = 5 * 60 * 1000
const refreshIfStale = () => {
  if (document.visibilityState === 'visible' && range.value && !loading.value && Date.now() - lastLoaded.value >= REFRESH_MS) load()
}
const refreshTimer = setInterval(refreshIfStale, REFRESH_MS)
document.addEventListener('visibilitychange', refreshIfStale)

// New states and backups arrive over the socket; reload (debounced) so the
// lanes stay current while the tab is open.
const { on: onSocket, off: offSocket } = useWebSocket()
let reloadTimer = null
const reloadSoon = () => {
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(load, 2000)
}
const onDeviceEvent = (e) => {
  if (e?.deviceId === props.device.id && /^(ping|cloud|check)\.|^device\.restarted$/.test(e.type)) reloadSoon()
}
const onBackup = (e) => {
  if (e?.deviceId === props.device.id) reloadSoon()
}
// A check that isn't deciding records no device event: reload when one of
// this device's checks changes status (its lane's last state differs).
const onChecksUpdated = (payload) => {
  const lanes = new Map((history.value?.lanes || []).filter((l) => l.kind === 'check').map((l) => [l.checkId, l]))
  const changed = (payload?.checks || []).some((c) => {
    if (c.deviceId !== props.device.id) return false
    const lane = lanes.get(c.id)
    return !lane || lane.segments.at(-1)?.state !== c.status
  })
  if (changed && range.value) reloadSoon()
}
onSocket('checks:updated', onChecksUpdated)
onSocket('device:event', onDeviceEvent)
onSocket('backup:completed', onBackup)
onSocket('backup:failed', onBackup)
onUnmounted(() => {
  clearTimeout(reloadTimer)
  clearTimeout(settleTimer)
  clearInterval(refreshTimer)
  document.removeEventListener('visibilitychange', refreshIfStale)
  offSocket('checks:updated', onChecksUpdated)
  offSocket('device:event', onDeviceEvent)
  offSocket('backup:completed', onBackup)
  offSocket('backup:failed', onBackup)
})

const start = computed(() => view.value?.from ?? new Date(history.value?.from).getTime())
const end = computed(() => view.value?.to ?? new Date(history.value?.to).getTime())
const viewSpan = computed(() => end.value - start.value)

// ---- Zoom and scroll ----
// Every change makes the view custom (range null); once it settles, a view
// ending now with a preset's exact span becomes that preset again (so it
// keeps up with now), and data is fetched if the view runs past what's loaded.
const chart = ref(null)
const axisTrack = ref(null)
const dragging = ref(false)
let settleTimer = null
const settle = () => {
  clearTimeout(settleTimer)
  settleTimer = setTimeout(() => {
    if (range.value || !view.value) return
    const now = Date.now()
    const preset = presetFor(view.value, now)
    if (preset) {
      range.value = preset
      return
    }
    const inFlight = pending && covers(pending, view.value, now)
    if (!inFlight && !covers(history.value, view.value, now)) load()
  }, 250)
}
const setView = (next) => {
  if (!next) return
  view.value = next
  range.value = null
  settle()
}

const trackRect = () => axisTrack.value?.getBoundingClientRect()
const anchorAt = (clientX) => {
  const rect = trackRect()
  return rect?.width ? (clientX - rect.left) / rect.width : 0.5
}
// Buttons and keys zoom around the middle, or keep "now" at the right edge.
const zoomBy = (factor, anchor) => {
  if (!view.value) return
  const now = Date.now()
  setView(zoomView(view.value, factor, anchor ?? (endsNow(view.value, now) ? 1 : 0.5), now))
}
// fraction: of the view's width; negative = earlier
const panBy = (fraction) => {
  if (!view.value) return
  setView(panView(view.value, fraction * viewSpan.value, Date.now()))
}
const backToNow = () => {
  if (!view.value) return
  const now = Date.now()
  setView(clampView({ from: now - viewSpan.value, to: now }, now))
}

const canZoomIn = computed(() => viewSpan.value > MIN_SPAN_MS)
const canZoomOut = computed(() => viewSpan.value < MAX_SPAN_MS)
const canPanBack = computed(() => Boolean(view.value) && view.value.from > Date.now() - MAX_BACK_MS + 1000)
const canPanForward = computed(() => Boolean(view.value) && !range.value && !endsNow(view.value, Date.now()))

// Ctrl/⌘ + wheel (and a trackpad pinch, which browsers send as one) zooms at
// the pointer; a sideways scroll (or Shift + wheel) scrolls in time. A plain
// vertical wheel is left to the page.
const onWheel = (e) => {
  if (!view.value) return
  const lineScale = e.deltaMode === 1 ? 16 : 1
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault()
    zoomBy(Math.exp(e.deltaY * lineScale * 0.002), anchorAt(e.clientX))
    return
  }
  const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : (e.shiftKey ? e.deltaY : 0)
  if (!dx) return
  e.preventDefault()
  const width = trackRect()?.width
  if (width) panBy((dx * lineScale) / width)
}

// Drag to scroll, two fingers to pinch. A drag of a few pixels or more is a
// scroll, not a click on a marker.
const pointers = new Map()
let drag = null
let pinch = null
let suppressClick = false
const pinchState = () => {
  const [a, b] = [...pointers.values()]
  return { dist: Math.hypot(a.x - b.x, a.y - b.y), anchor: anchorAt((a.x + b.x) / 2), view: { ...view.value } }
}
const onPointerDown = (e) => {
  if (!view.value || (e.pointerType === 'mouse' && e.button !== 0)) return
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (pointers.size === 1) {
    drag = { x: e.clientX, view: { ...view.value }, moved: false }
  } else if (pointers.size === 2) {
    drag = null
    pinch = pinchState()
  }
}
const onPointerMove = (e) => {
  if (!pointers.has(e.pointerId)) return
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (pinch && pointers.size >= 2) {
    const { dist } = pinchState()
    if (dist > 0 && pinch.dist > 0) {
      view.value = zoomView(pinch.view, pinch.dist / dist, pinch.anchor, Date.now())
      range.value = null
    }
    return
  }
  if (!drag) return
  const dx = e.clientX - drag.x
  if (!drag.moved) {
    if (Math.abs(dx) < 5) return
    drag.moved = true
    dragging.value = true
    hover.value = null
    chart.value?.setPointerCapture?.(e.pointerId)
  }
  const width = trackRect()?.width
  if (!width) return
  view.value = panView(drag.view, (-dx / width) * (drag.view.to - drag.view.from), Date.now())
  range.value = null
}
const onPointerUp = (e) => {
  if (!pointers.delete(e.pointerId)) return
  if (drag?.moved || pinch) {
    suppressClick = true
    setTimeout(() => { suppressClick = false }, 0)
    settle()
  }
  if (pointers.size < 2) pinch = null
  if (pointers.size === 0) {
    drag = null
    dragging.value = false
  }
}
const onClickCapture = (e) => {
  if (!suppressClick) return
  suppressClick = false
  e.stopPropagation()
  e.preventDefault()
}
const onKey = (e) => {
  const actions = {
    '+': () => zoomBy(0.5),
    '=': () => zoomBy(0.5),
    '-': () => zoomBy(2),
    _: () => zoomBy(2),
    ArrowLeft: () => panBy(-0.25),
    ArrowRight: () => panBy(0.25),
  }
  const action = actions[e.key]
  if (!action || e.ctrlKey || e.metaKey || e.altKey) return
  e.preventDefault()
  action()
}

const showTip = (e, lines) => {
  if (!dragging.value) hover.value = { x: e.clientX, y: e.clientY, lines }
}

// What lies in the view: segments and windows overlapping it, markers in it.
const overlaps = (from, to) => new Date(to).getTime() > start.value && new Date(from).getTime() < end.value
const visible = (segments) => (segments || []).filter((s) => overlaps(s.from, s.to))
const visibleMarkers = computed(() => (history.value?.markers || []).filter((m) => {
  const t = new Date(m.at).getTime()
  return t >= start.value && t <= end.value
}))
// Hourly response time: hours overlapping the view, on a scale from what is shown.
const hasResponseTime = computed(() => Boolean(history.value?.responseTime?.length))
const rttInView = computed(() => (history.value?.responseTime || [])
  .filter((p) => overlaps(p.at, new Date(p.at).getTime() + HOUR_MS)))
// A wide view folds hours into wider columns (models/ping-history.js rttGroup).
const rttBucket = computed(() => rttBucketMs(end.value - start.value))
const rttBucketHours = computed(() => rttBucket.value / HOUR_MS)
const rttColumns = computed(() => rttGroup(rttInView.value, rttBucket.value))
const rttScaleMs = computed(() => rttScale(rttColumns.value))
const visibleRtt = computed(() => rttColumns.value.map((point) => ({ point, col: rttColumn(point, rttScaleMs.value) })))
const rttTipLines = (point) => {
  const from = new Date(point.at)
  const to = new Date(from.getTime() + (point.spanMs || HOUR_MS))
  const sameDay = from.toDateString() === to.toDateString()
  return [`Response time, ${fmt(from)} – ${sameDay ? format(to, 'HH:mm') : fmt(to)}`, ...rttLines(point)]
}

const pct = (t) => {
  const v = ((new Date(t).getTime() - start.value) / (end.value - start.value)) * 100
  return Math.min(100, Math.max(0, v))
}
const span = (from, to) => {
  const left = pct(from)
  return { left: `${left}%`, width: `${Math.max(pct(to) - left, 0.15)}%` }
}

const hasCombined = computed(() => history.value?.lanes.some((l) => l.key === 'combined'))
const hasCheckLane = computed(() => history.value?.lanes.some((l) => l.key === 'check' || l.kind === 'check'))
const hasPausedCheck = computed(() => history.value?.lanes.some((l) => l.kind === 'check' && visible(l.segments).some((s) => s.state === 'paused')))
const laneIcon = (lane) => (lane.kind === 'check' ? checkTypeInfo(lane.type).icon : LANE_ICONS[lane.key] || 'mdi-cloud-outline')
// Per check lane with hourly data in view: its latency columns on their own scale.
const checkStrips = computed(() => {
  const out = {}
  for (const lane of history.value?.lanes || []) {
    if (lane.kind !== 'check' || !lane.latency?.length) continue
    const points = lane.latency.map(checkLatencyPoint).filter((p) => overlaps(p.at, new Date(p.at).getTime() + HOUR_MS))
    if (!points.length) continue
    const columns = rttGroup(points, rttBucket.value)
    const scale = rttScale(columns)
    out[lane.key] = { scale, columns: columns.map((point) => ({ point, col: rttColumn(point, scale) })) }
  }
  return out
})
const checkLatencyTip = (lane, point) => {
  const from = new Date(point.at)
  const to = new Date(from.getTime() + (point.spanMs || HOUR_MS))
  const sameDay = from.toDateString() === to.toDateString()
  return [`${lane.label}, ${fmt(from)} – ${sameDay ? format(to, 'HH:mm') : fmt(to)}`, ...checkLatencyLines(point)]
}
const cloudLane = computed(() => history.value?.lanes.find((l) => l.key === 'cloud'))
const hasRemoved = computed(() => Boolean(cloudLane.value?.segments.some((s) => s.state === 'removed')))
const laneLabel = (lane) => (lane.key === 'combined' ? 'Both agree?' : lane.label)

// Today's times without a date, any other day's with one.
const fmt = (t) => format(new Date(t), isSameDay(new Date(t), new Date()) ? 'HH:mm' : 'MMM d, HH:mm')
const duration = (from, to) => formatDistanceStrict(new Date(from), new Date(to))

const segmentLines = (lane, seg) => {
  const when = `${fmt(seg.from)} – ${fmt(seg.to)} (${duration(seg.from, seg.to)})`
  if (lane.key === 'combined') {
    const cloud = cloudLane.value?.label || 'The cloud'
    if (seg.reason === 'ping-only') return [`Answers ping, ${cloud} says offline`, when, 'The address may belong to another device.']
    if (seg.reason === 'cloud-only') return [`${cloud} sees it, ping doesn't`, when, 'Up, but NetHelper can\'t reach it.']
    if (seg.state === 'unknown') return ['No data', when]
    return [seg.state === 'online' ? 'Both see it online' : 'Both see it offline', when]
  }
  if (lane.kind === 'check') {
    const [first, ...rest] = checkSegmentLines(lane, seg)
    return [first, when, ...rest]
  }
  // A watched device's deciding service check, and the status it gave (else ping's)
  if (lane.key === 'check') {
    if (seg.state === 'unknown') return ['No check deciding the status (ping decides)', when]
    return [`${lane.label}: ${CHECK_STATE_LABELS[seg.state] || seg.state}`, when]
  }
  if (lane.key === 'status') {
    if (seg.state === 'unknown') return ['Status: No data', when]
    return [`Status: ${STATE_LABELS[seg.state] || seg.state}`, when, seg.source === 'check' ? 'From the check' : 'From ping']
  }
  return [`${lane.label}: ${STATE_LABELS[seg.state] || seg.state}`, when]
}

const changeWindows = computed(() =>
  (history.value?.markers || []).filter((m) => m.kind === 'backup' && m.changed && m.changedSince)
)
const visibleChangeWindows = computed(() => changeWindows.value.filter((m) => overlaps(m.changedSince, m.at)))
const changeWindowLines = (m) => [
  'Config changed on the device',
  `Some time between ${fmt(m.changedSince)} and ${fmt(m.at)}`,
  'Found by comparing two backups; who changed it is not known.',
  ...(canCompare(m) ? ['Click to see what changed.'] : []),
]
const fmtFull = (t) => format(new Date(t), 'MMM d, HH:mm')
const windowText = computed(() => {
  if (!view.value) return ''
  const preset = HISTORY_RANGES.find((r) => r.value === range.value)
  // Up to two days in hours ("24 hours", "36 hours"), then in days.
  const length = formatDistanceStrict(0, viewSpan.value, { unit: viewSpan.value <= 2 * DAY_MS ? 'hour' : 'day' })
  if (preset) return `Last ${length}`
  return `${fmtFull(start.value)} – ${fmtFull(end.value)} (${length})`
})

// A change opens the Compare dialog with the backup that found it and the
// success before it preselected. Backup contents are operator+ (they carry
// secrets), so viewers get the timeline only.
const authStore = useAuthStore()
const backupsStore = useBackupsStore()
const notifications = useNotificationsStore()
const canManage = computed(() => ['admin', 'operator'].includes(authStore.user?.role))
const compareDialog = ref(null)
const canCompare = (m) => canManage.value && m.kind === 'backup' && m.changed && Boolean(m.changedSinceId)
const compare = (m) => {
  if (!canCompare(m)) return
  hover.value = null
  compareDialog.value.open({
    to: { id: m.id, createdAt: m.at },
    from: { id: m.changedSinceId, createdAt: m.changedSince },
    loadHistory: () => backupsStore.fetchDeviceBackupHistory(props.device.id),
  })
}

const markerClass = (m) => {
  if (m.kind === 'restart') return 'restart'
  if (m.status === 'failed') return 'backup-failed'
  return m.changed ? 'backup-changed' : 'backup'
}
const markerIcon = (m) => {
  if (m.kind === 'restart') return 'mdi-restart'
  if (m.status === 'failed') return 'mdi-alert-circle'
  return m.changed ? 'mdi-file-document-edit' : 'mdi-content-save'
}
const markerLines = (m) => {
  if (m.kind === 'restart') {
    return ['Restarted', fmt(m.at), ...(m.source === 'cloud' ? [`Reported by ${cloudLane.value?.label || 'the cloud'}`] : [])]
  }
  const lines = [`${m.trigger === 'manual' ? 'Manual' : 'Scheduled'} backup`, fmt(m.at)]
  if (m.status === 'failed') lines.push(`Failed: ${m.error || 'unknown error'}`)
  else if (m.changed) lines.push('Config changed since the previous backup', ...(canCompare(m) ? ['Click to see what changed.'] : []))
  else lines.push('No change')
  if (m.warning) lines.push(m.warning)
  return lines
}

const ticks = computed(() => {
  if (!history.value || !(viewSpan.value > 0)) return []
  // Fewer labels on a phone's narrow track, or they overlap.
  return niceTicks(start.value, end.value, xs.value ? 3 : 6)
    .map((tick) => ({ ...tick, pct: ((tick.t - start.value) / viewSpan.value) * 100 }))
})

// Time spent in each notable state in the time shown.
const totals = computed(() => {
  if (!history.value) return []
  const clipped = (s) => Math.max(0, Math.min(new Date(s.to).getTime(), end.value) - Math.max(new Date(s.from).getTime(), start.value))
  const sum = (lane, test) => (lane?.segments || [])
    .filter(test)
    .reduce((ms, s) => ms + clipped(s), 0)
  const human = (ms) => (ms ? formatDistanceStrict(0, ms) : 'none')
  const out = []
  const ping = history.value.lanes.find((l) => l.key === 'ping')
  const combined = history.value.lanes.find((l) => l.key === 'combined')
  out.push({ label: 'No ping reply', value: human(sum(ping, (s) => s.state === 'offline')), color: 'error' })
  const check = history.value.lanes.find((l) => l.key === 'check')
  if (check) out.push({ label: 'Check down', value: human(sum(check, (s) => s.state === 'offline')), color: 'error' })
  for (const lane of history.value.lanes.filter((l) => l.kind === 'check')) {
    const down = sum(lane, (s) => s.state === 'down')
    if (down) out.push({ label: `${lane.label} down`, value: human(down), color: 'error' })
  }
  if (combined) {
    const cloud = cloudLane.value?.label || 'cloud'
    out.push({ label: `Ping only (${cloud} offline)`, value: human(sum(combined, (s) => s.reason === 'ping-only')), color: 'warning' })
    out.push({ label: `${cloud} only (no ping)`, value: human(sum(combined, (s) => s.reason === 'cloud-only')), color: 'warning' })
  }
  if (hasResponseTime.value) {
    const rtt = rttTotals(rttInView.value)
    if (rtt.checks) {
      out.push({ label: 'Average response', value: rtt.avgMs == null ? 'no replies' : msText(rtt.avgMs) })
      out.push({ label: 'Pings lost', value: `${rtt.lossPct}%`, color: rtt.lossPct > 0 ? 'warning' : undefined })
    }
  }
  const changes = visibleChangeWindows.value.length
  out.push({ label: 'Config changes found', value: String(changes), color: changes ? 'primary' : undefined })
  return out
})
</script>

<style scoped>
.history-subtitle {
  white-space: normal;
}
.history-chart {
  position: relative;
  cursor: grab;
  /* vertical swipes still scroll the page; sideways drags and pinches are ours */
  touch-action: pan-y;
  user-select: none;
  outline: none;
}
.history-chart.dragging {
  cursor: grabbing;
}
.history-chart:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary-text));
  outline-offset: 4px;
  border-radius: 4px;
}
.history-row,
.history-axis,
.history-markers {
  display: flex;
  align-items: center;
}
.history-markers {
  position: absolute;
  inset: 16px 0 28px 0;
  pointer-events: none;
}
.history-label {
  flex: 0 0 150px;
  font-size: 0.8125rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding-right: 8px;
}
.history-track {
  position: relative;
  flex: 1 1 auto;
  height: 28px;
  margin: 4px 0;
}
.history-row .history-track {
  border-radius: 4px;
  overflow: hidden;
  background: rgba(var(--v-border-color), var(--v-border-opacity));
}
.marker-track {
  height: 100%;
  margin: 0;
}
.axis-track {
  height: 20px;
}
.history-tick {
  position: absolute;
  transform: translateX(-50%);
  font-size: 0.75rem;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
  white-space: nowrap;
}
.history-tick.edge-start {
  transform: none;
}
.history-tick.edge-end {
  transform: translateX(-100%);
}
.history-segment {
  position: absolute;
  top: 0;
  bottom: 0;
}
.history-segment.combined {
  top: 6px;
  bottom: 6px;
}
.state-online {
  background: rgb(var(--v-theme-success));
}
.state-offline {
  background: rgb(var(--v-theme-error));
}
.state-warning {
  background: rgb(var(--v-theme-warning));
}
.state-maintenance {
  background: rgba(var(--v-theme-on-surface), 0.4);
}
.state-removed {
  background: rgba(var(--v-theme-on-surface), 0.25);
}
.state-unknown {
  background: repeating-linear-gradient(
    135deg,
    transparent 0 6px,
    rgba(var(--v-theme-on-surface), 0.12) 6px 12px
  );
}
.config-track {
  background: transparent !important;
  border: 1px dashed rgba(var(--v-border-color), var(--v-border-opacity));
}
.history-change-window,
.swatch.change-window {
  background: rgba(var(--v-theme-primary), 0.25);
  border-left: 2px solid rgb(var(--v-theme-primary));
  border-right: 2px solid rgb(var(--v-theme-primary));
}
.history-change-window {
  position: absolute;
  top: 0;
  bottom: 0;
}
.history-marker {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 0;
  border-left: 2px dashed rgba(var(--v-theme-on-surface), 0.45);
  pointer-events: auto;
  cursor: default;
}
.history-change-window.clickable,
.history-marker.clickable {
  cursor: pointer;
}
.history-change-window.clickable:hover,
.history-change-window.clickable:focus-visible {
  background: rgba(var(--v-theme-primary), 0.4);
  outline: none;
}
.history-marker::after {
  /* a wider invisible hit area */
  content: '';
  position: absolute;
  inset: 0 -5px;
}
.history-marker-icon {
  position: absolute;
  top: -14px;
  left: -8px;
}
.history-marker.backup-changed {
  border-left: 2px solid rgb(var(--v-theme-primary));
}
.history-marker.backup-changed .history-marker-icon {
  color: rgb(var(--v-theme-primary-text));
}
.history-marker.backup-failed {
  border-left-color: rgb(var(--v-theme-error));
}
.history-marker.backup-failed .history-marker-icon {
  color: rgb(var(--v-theme-error));
}
.history-marker.restart {
  border-left: 2px dotted rgb(var(--v-theme-warning));
}
.history-marker.restart .history-marker-icon {
  color: rgb(var(--v-theme-warning-text));
}
.history-chart {
  padding-top: 16px;
}
.legend {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.swatch {
  display: inline-block;
  width: 14px;
  height: 10px;
  border-radius: 2px;
}
.line {
  display: inline-block;
  width: 0;
  height: 12px;
  border-left: 2px dashed rgba(var(--v-theme-on-surface), 0.45);
}
.line.backup-changed {
  border-left: 2px solid rgb(var(--v-theme-primary));
}
.line.restart {
  border-left: 2px dotted rgb(var(--v-theme-warning));
}
.history-tooltip {
  position: fixed;
  z-index: 2000;
  max-width: min(320px, calc(100vw - 16px));
  padding: 6px 10px;
  border-radius: 4px;
  font-size: 0.8125rem;
  pointer-events: none;
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
}
/* A check's latency: lower than the Response time lane, under its check */
.history-row .rtt-track.check-latency-track {
  height: 26px;
  margin-top: 0;
}
/* Response time: a taller track; each hour a column with a min-max band and an average tick */
.history-row .rtt-track {
  height: 44px;
  background: rgba(var(--v-border-color), calc(var(--v-border-opacity) * 0.6));
}
.rtt-column {
  position: absolute;
  top: 0;
  bottom: 0;
}
.rtt-column.rtt-loss {
  background: rgba(var(--v-theme-warning), 0.22);
}
.rtt-column.rtt-down {
  background: rgba(var(--v-theme-error), 0.35);
}
.rtt-band,
.swatch.rtt-band-swatch {
  background: rgba(var(--v-theme-primary), 0.35);
}
.rtt-band {
  position: absolute;
  left: 15%;
  right: 15%;
  border-radius: 1px;
}
.rtt-avg {
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: rgb(var(--v-theme-primary-text));
}
.rtt-clipped {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  background: rgb(var(--v-theme-primary-text));
}
.swatch.rtt-loss-swatch {
  background: rgba(var(--v-theme-warning), 0.5);
}
@media (max-width: 599.98px) {
  .history-label {
    flex-basis: 90px;
    font-size: 0.75rem;
    line-height: 1.15;
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
</style>
