<template>
  <div>
    <v-container fluid class="pa-4">
      <div class="page-header">
        <div class="page-heading">
          <h1 class="page-title">Run History</h1>
          <p class="page-subtitle">
            Every automation run: Run now, schedules, and alert triggers. Finished runs are kept for
            90 days by default.
          </p>
        </div>
        <v-btn variant="text" prepend-icon="mdi-arrow-left" to="/automations">Automations</v-btn>
      </div>

      <v-card>
        <v-card-title class="d-flex align-center flex-wrap ga-2">
          <v-select
            v-model="automationFilter"
            :items="automationItems"
            label="Automation"
            density="compact"
            hide-details
            clearable
            style="max-width: 260px"
            @update:model-value="reload(1)"
          />
          <v-select
            v-model="statusFilter"
            :items="EXECUTION_STATUSES"
            item-title="title"
            item-value="value"
            label="Status"
            density="compact"
            hide-details
            clearable
            style="max-width: 180px"
            @update:model-value="reload(1)"
          />
          <v-select
            v-model="triggerFilter"
            :items="EXECUTION_TRIGGERS"
            item-title="title"
            item-value="value"
            label="Started by"
            density="compact"
            hide-details
            clearable
            style="max-width: 180px"
            @update:model-value="reload(1)"
          />
          <v-chip
            v-if="deviceFilter"
            closable
            size="small"
            prepend-icon="mdi-router-network"
            @click:close="clearDeviceFilter"
          >
            {{ deviceFilterName }}
          </v-chip>
          <v-spacer />
          <v-btn variant="text" icon="mdi-refresh" title="Refresh" :loading="store.loading" @click="reload()" />
        </v-card-title>

        <v-data-table-server
          v-model:page="page"
          v-model:items-per-page="itemsPerPage"
          :headers="shownHeaders"
          :items="store.items"
          :items-length="store.total"
          :loading="store.loading"
          :items-per-page-options="[10, 25, 50, 100]"
          item-value="id"
          hover
          @update:options="onTableOptions"
          @click:row="(_, { item }) => openDetail(item)"
        >
          <template #[`item.status`]="{ item }">
            <v-chip
              :color="executionStatusMeta(item.status).color"
              :prepend-icon="executionStatusMeta(item.status).icon"
              size="small"
              variant="tonal"
            >
              {{ executionStatusMeta(item.status).title }}
            </v-chip>
          </template>

          <template #[`item.automation`]="{ item }">
            <router-link
              v-if="item.automation"
              :to="`/automations/builder/${item.automation.id}`"
              class="plain-link"
              @click.stop
            >
              {{ item.automation.name }}
            </router-link>
            <div v-if="item.error" class="text-caption text-error run-error" :title="item.error">{{ item.error }}</div>
          </template>

          <template #[`item.device`]="{ item }">
            <router-link v-if="item.device" :to="`/devices/${item.device.id}`" class="plain-link" @click.stop>
              {{ item.device.name }}
            </router-link>
            <span v-else class="text-medium-emphasis">—</span>
          </template>

          <template #[`item.trigger`]="{ item }">
            <v-icon size="small" class="mr-1">{{ triggerMeta(item.trigger).icon }}</v-icon>
            {{ triggerMeta(item.trigger).title }}
            <div v-if="item.triggeredBy" class="text-caption text-medium-emphasis">by {{ item.triggeredBy.name }}</div>
          </template>

          <template #[`item.createdAt`]="{ item }">
            <span :title="formatDate(item.startedAt || item.createdAt)">{{ timeAgo(item.startedAt || item.createdAt) }}</span>
          </template>

          <template #[`item.duration`]="{ item }">
            {{ formatDuration(item.duration) }}
          </template>

          <template #[`item.actions`]="{ item }">
            <v-btn
              v-if="canEdit && ['pending', 'running', 'waiting'].includes(item.status)"
              icon="mdi-cancel"
              size="small"
              variant="text"
              title="Cancel run"
              :loading="cancelling === item.id"
              @click.stop="cancelRun(item)"
            />
            <v-btn icon="mdi-text-box-search-outline" size="small" variant="text" title="Details" @click.stop="openDetail(item)" />
          </template>

          <template #no-data>
            <div class="py-8 text-center text-medium-emphasis">
              <v-icon size="40" class="mb-2">mdi-history</v-icon>
              <div>No runs match these filters.</div>
            </div>
          </template>
        </v-data-table-server>
      </v-card>
    </v-container>

    <!-- Run detail -->
    <v-dialog v-model="detailOpen" max-width="760" :fullscreen="$vuetify.display.xs" scrollable>
      <v-card v-if="detail">
        <v-card-title class="d-flex flex-wrap align-center ga-2">
          <v-icon :color="executionStatusMeta(detail.status).color">{{ executionStatusMeta(detail.status).icon }}</v-icon>
          {{ detail.automation?.name || 'Automation run' }}
          <v-spacer />
          <v-btn icon="mdi-close" variant="text" size="small" @click="detailOpen = false" />
        </v-card-title>
        <v-card-subtitle class="pb-2">
          {{ executionStatusMeta(detail.status).title }}
          · {{ triggerMeta(detail.trigger).title }}
          <span v-if="detail.device"> · {{ detail.device.name }}</span>
          · {{ formatDate(detail.startedAt || detail.createdAt) }}
          · {{ formatDuration(detail.duration) }}
        </v-card-subtitle>
        <v-divider />
        <v-card-text>
          <v-alert v-if="detail.error" type="error" variant="tonal" density="compact" class="mb-4">
            {{ detail.error }}
          </v-alert>
          <!-- User Approval steps waiting on someone -->
          <v-card
            v-for="approval in openApprovals"
            :key="approval.id"
            variant="tonal"
            color="warning"
            class="mb-4"
          >
            <v-card-text>
              <div class="text-subtitle-2 mb-1">
                <v-icon size="small" class="mr-1">mdi-account-clock</v-icon>
                {{ approval.label }}: approval needed
              </div>
              <p class="text-body-2 mb-2 approval-message">{{ approval.message }}</p>
              <div class="text-caption mb-2">
                {{ approval.minRole === 'admin' ? 'An admin decides' : 'An operator or admin decides' }}
                · asked {{ formatDate(approval.requestedAt) }}
                · without a decision by {{ formatDate(approval.expiresAt) }} the run takes the “not approved” branch
              </div>
              <template v-if="approval.canDecide">
                <v-textarea
                  v-model="approvalNotes[approval.id]"
                  label="Note (optional)"
                  variant="outlined"
                  density="compact"
                  rows="1"
                  auto-grow
                  counter="1000"
                  hide-details="auto"
                  class="mb-2"
                />
                <div class="d-flex flex-wrap ga-2">
                  <v-btn color="success" variant="flat" prepend-icon="mdi-check" :loading="deciding === approval.id + 'approved'" :disabled="!!deciding" @click="decide(approval, 'approved')">
                    Approve
                  </v-btn>
                  <v-btn color="error" variant="tonal" prepend-icon="mdi-close" :loading="deciding === approval.id + 'rejected'" :disabled="!!deciding" @click="decide(approval, 'rejected')">
                    Reject
                  </v-btn>
                </div>
              </template>
              <div v-else class="text-caption">
                {{ approval.minRole === 'admin' ? 'Only an admin can decide this one.' : 'An operator or admin can decide this one.' }}
              </div>
            </v-card-text>
          </v-card>
          <div v-if="!steps.length" class="text-medium-emphasis">
            {{ ['pending', 'running', 'waiting'].includes(detail.status) ? 'The run hasn\'t finished yet.' : 'No steps were recorded.' }}
          </div>
          <v-list v-else density="compact" class="py-0">
            <v-list-item v-for="step in steps" :key="step.nodeId" class="px-0">
              <template #prepend>
                <v-icon :color="stepMeta(step.status).color" class="mr-2">{{ stepMeta(step.status).icon }}</v-icon>
              </template>
              <v-list-item-title>
                {{ step.label }}
                <span class="text-caption text-medium-emphasis">· {{ stepMeta(step.status).title }}</span>
              </v-list-item-title>
              <v-list-item-subtitle v-if="step.hidden" class="step-detail">
                {{ step.detail?.decision ? `${decisionText(step.detail)} · ` : '' }}Only operators and admins can see the rest: it draws on configuration data
              </v-list-item-subtitle>
              <v-list-item-subtitle v-else-if="step.error" class="text-error step-detail">{{ step.error }}</v-list-item-subtitle>
              <v-list-item-subtitle v-else-if="step.reason" class="step-detail">{{ step.reason }}</v-list-item-subtitle>
              <div v-else-if="step.result?.ai" class="ai-answer mt-1">
                <p class="text-body-2 mb-1">{{ step.result.summary }}</p>
                <div class="d-flex flex-wrap ga-1 mb-1">
                  <v-chip size="x-small" :color="severityColor(step.result.severity)" variant="tonal">{{ step.result.severity }}</v-chip>
                  <v-chip v-if="step.result.label" size="x-small" variant="outlined">{{ step.result.label }}</v-chip>
                  <v-chip size="x-small" variant="text">confidence: {{ step.result.confidence }}</v-chip>
                </div>
                <ul v-if="step.result.findings?.length" class="text-caption mb-1 ai-findings">
                  <li v-for="(finding, i) in step.result.findings" :key="i">{{ finding }}</li>
                </ul>
                <div v-if="step.result.proposals?.length" class="text-caption mb-1">
                  <div class="font-weight-medium">Proposed (runs only after approval):</div>
                  <ul class="ai-findings">
                    <li v-for="(p, i) in step.result.proposals" :key="i">{{ proposalText(p) }}</li>
                  </ul>
                </div>
                <div v-if="step.result.proposalsDropped?.length" class="text-caption text-medium-emphasis mb-1">
                  Left out: {{ step.result.proposalsDropped.map((d) => `${d.action} ${d.target || '(this run)'}: ${d.why}`).join('; ') }}
                </div>
                <details v-if="step.result.report" class="mb-1">
                  <summary class="text-caption">Report</summary>
                  <p class="text-body-2 mt-1 mb-0 ai-report">{{ step.result.report }}</p>
                </details>
                <div class="text-caption text-medium-emphasis">{{ aiRunText(step.result.ai) }}</div>
                <div v-if="step.result.ai.sections" class="text-caption text-medium-emphasis">
                  Sent: {{ sentText(step.result.ai.sections) }}
                </div>
                <div v-if="step.result.ai.tools" class="text-caption text-medium-emphasis">
                  Looked at: {{ toolTrailText(step.result.ai.tools) }}
                </div>
              </div>
              <div v-else-if="Array.isArray(step.result?.done)" class="text-caption mt-1">
                <div v-if="!step.result.done.length" class="text-medium-emphasis">{{ step.result.note || 'Nothing to carry out' }}</div>
                <div v-for="(d, i) in step.result.done" :key="i">
                  <v-icon size="x-small" :color="d.ok ? 'success' : 'error'">{{ d.ok ? 'mdi-check' : 'mdi-close' }}</v-icon>
                  {{ proposalText({ action: d.action, targetName: d.target }) }}: {{ d.ok ? d.result : d.error }}
                </div>
              </div>
              <v-list-item-subtitle v-else-if="step.detail?.decision" class="step-detail">
                {{ decisionText(step.detail) }}
              </v-list-item-subtitle>
              <v-list-item-subtitle v-else-if="step.result !== undefined" class="step-detail">
                {{ describeResult(step.result) }}
              </v-list-item-subtitle>
            </v-list-item>
          </v-list>
        </v-card-text>
        <v-card-actions v-if="canEdit && ['pending', 'running', 'waiting'].includes(detail.status)">
          <v-spacer />
          <v-btn color="warning" variant="tonal" prepend-icon="mdi-cancel" :loading="cancelling === detail.id" @click="cancelRun(detail)">
            Cancel run
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useExecutionsStore } from '@/stores/executions'
import { aiRunText, toolTrailText, proposalText } from '@/models/ai'
import { APPROVAL_DECISIONS } from '@/models/automation-nodes'
import executionsService from '@/services/executions.service'
import { useAutomationsStore } from '@/stores/automations'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import { useWebSocket } from '@/composables/useWebSocket'
import { usePhoneColumns } from '@/composables/usePhoneColumns'
import {
  EXECUTION_STATUSES,
  EXECUTION_TRIGGERS,
  STEP_STATUSES,
  executionStatusMeta,
  triggerMeta,
  formatDuration
} from '@/models/executions'

useWebSocket() // live status as runs start and finish

const route = useRoute()
const router = useRouter()
const store = useExecutionsStore()
const automationsStore = useAutomationsStore()
const authStore = useAuthStore()
const notifications = useNotificationsStore()

const canEdit = computed(() => ['admin', 'operator'].includes(authStore.userRole))

const automationFilter = ref(route.query.automationId || null)
const statusFilter = ref(route.query.status || null)
const triggerFilter = ref(route.query.trigger || null)
// From the device page's Recent Automation Runs card (?deviceId=)
const deviceFilter = ref(route.query.deviceId || null)
const deviceFilterName = computed(() =>
  store.items.find((r) => r.device?.id === deviceFilter.value)?.device?.name || 'One device')
const page = ref(1)
const itemsPerPage = ref(25)
const cancelling = ref(null)
const detailOpen = ref(false)
const detail = ref(null)

const headers = [
  { title: 'Status', key: 'status', sortable: false, width: 130 },
  { title: 'Automation', key: 'automation', sortable: false },
  { title: 'Device', key: 'device', sortable: false },
  { title: 'Started by', key: 'trigger', sortable: false },
  { title: 'When', key: 'createdAt', sortable: false },
  { title: 'Duration', key: 'duration', sortable: false },
  { title: '', key: 'actions', sortable: false, align: 'end', width: 96 }
]
const shownHeaders = usePhoneColumns(headers, ['status', 'automation', 'device', 'createdAt', 'actions'])

const automationItems = computed(() =>
  automationsStore.automations.map((a) => ({ title: a.name, value: a.id }))
)

const steps = computed(() => detail.value?.output?.results || [])

async function reload(toPage = page.value) {
  page.value = toPage
  try {
    await store.fetch({
      automationId: automationFilter.value,
      status: statusFilter.value,
      trigger: triggerFilter.value,
      deviceId: deviceFilter.value,
      page: page.value,
      limit: itemsPerPage.value
    })
  } catch (error) {
    notifications.showError(error.userMessage || error.message || 'Failed to load run history')
  }
}

function clearDeviceFilter() {
  deviceFilter.value = null
  router.replace({ query: { ...route.query, deviceId: undefined } })
  reload(1)
}

function onTableOptions(options) {
  page.value = options.page
  itemsPerPage.value = options.itemsPerPage
  reload()
}

async function openDetail(item) {
  detail.value = item
  detailOpen.value = true
  approvals.value = []
  try {
    detail.value = await store.fetchOne(item.id)
    await loadApprovals()
  } catch (error) {
    notifications.showError(error.userMessage || error.message || 'Failed to load the run')
  }
}

// User Approval steps of the open run
const approvals = ref([])
const approvalNotes = ref({})
const deciding = ref(null)
const openApprovals = computed(() => approvals.value.filter((a) => a.status === 'pending'))

async function loadApprovals() {
  const id = detail.value?.id
  if (!id) return
  const hasApproval = detail.value.status === 'waiting' || steps.value.some((s) => s.type === 'condition:user-approval')
  approvals.value = hasApproval ? await executionsService.approvals({ executionId: id }) : []
}

async function decide(approval, decision) {
  deciding.value = approval.id + decision
  try {
    await executionsService.decide(approval.id, decision, approvalNotes.value[approval.id])
    notifications.showSuccess(decision === 'approved' ? 'Approved: the run goes on' : 'Rejected: the run takes the “not approved” branch')
    await loadApprovals()
  } catch (error) {
    notifications.showError(error.userMessage || error.message || 'Failed to record the decision')
    await loadApprovals().catch(() => {})
  } finally {
    deciding.value = null
  }
}

function decisionText(detailInfo) {
  const meta = APPROVAL_DECISIONS[detailInfo.decision] || { title: detailInfo.decision }
  const parts = [meta.title]
  if (detailInfo.by) parts.push(`by ${detailInfo.by}`)
  if (detailInfo.at) parts.push(formatDate(detailInfo.at))
  if (detailInfo.note) parts.push(`“${detailInfo.note}”`)
  return parts.join(' · ')
}

// A decision made elsewhere (another user, the expiry) refreshes the open run.
watch(() => store.approvalsAt, () => {
  if (detailOpen.value) loadApprovals().catch(() => {})
})

async function cancelRun(item) {
  cancelling.value = item.id
  try {
    const row = await store.cancel(item.id)
    if (detail.value?.id === item.id) detail.value = { ...detail.value, ...row }
    notifications.showSuccess(item.status === 'running'
      ? 'Cancelled: the run stops before its next step'
      : 'Run cancelled')
  } catch (error) {
    notifications.showError(error.userMessage || error.message || 'Failed to cancel the run')
  } finally {
    cancelling.value = null
  }
}

// A run started or finished that isn't on this page.
watch(() => store.staleAt, () => {
  if (!store.loading) reload()
})

// Keep an open detail current while its run progresses.
watch(() => store.items.find((r) => r.id === detail.value?.id)?.status, async (status, previous) => {
  if (!detailOpen.value || !status || status === previous) return
  detail.value = await store.fetchOne(detail.value.id).catch(() => detail.value)
})

onMounted(() => {
  if (!automationsStore.automations.length) automationsStore.fetchAutomations().catch(() => {})
  // ?execution=<id>: from an approval notice (status bar or a channel's link)
  if (route.query.execution) openDetail({ id: String(route.query.execution) })
})

function stepMeta(status) {
  return STEP_STATUSES[status] || { title: status, color: 'grey', icon: 'mdi-help' }
}

const severityColor = (severity) => ({ critical: 'error', warning: 'warning' })[severity] || 'info'

// Which context sections went to the model, and why any were left out
function sentText(sections = []) {
  return sections.map((s) => (s.note ? `${s.name} (${s.note})` : `${s.name}${s.cut ? ' (cut)' : ''}`)).join(' · ') || 'nothing'
}

function describeResult(result) {
  if (result === 'true') return 'Condition matched'
  if (result === 'false') return 'Condition did not match'
  if (result && typeof result === 'object') {
    return Object.entries(result).map(([k, v]) => `${k}: ${v}`).join(' · ')
  }
  return String(result)
}

function formatDate(value) {
  return value ? new Date(value).toLocaleString() : '—'
}

function timeAgo(value) {
  if (!value) return '—'
  const seconds = Math.round((Date.now() - new Date(value).getTime()) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.round(hours / 24)} d ago`
}
</script>

<style scoped>
.plain-link {
  color: rgb(var(--v-theme-primary-text));
  text-decoration: none;
}

.plain-link:hover {
  text-decoration: underline;
}

.run-error {
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Phones have no hover for the title tooltip: show the whole text. */
@media (max-width: 599.98px) {
  .run-error {
    max-width: none;
    white-space: normal;
  }
}

.ai-answer {
  white-space: normal;
}

.approval-message {
  white-space: pre-line;
}
.ai-report {
  white-space: pre-line;
}
.ai-findings {
  padding-left: 1.2em;
}

.step-detail {
  white-space: normal;
  -webkit-line-clamp: unset;
  line-clamp: unset;
}
</style>
