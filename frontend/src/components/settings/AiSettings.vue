<template>
  <div class="ai-settings">
    <div class="mb-4">
      <h2 class="text-h6 font-weight-bold mb-1">AI</h2>
      <p class="text-body-2 text-medium-emphasis mb-0">
        The model that automation AI steps (Analyze, Investigate) and the Ask panel call, what it may read, and how much it may spend.
        Assistants connected over MCP (Settings → API tokens) don't use this: they bring their own model.
      </p>
    </div>

    <v-alert v-if="loadError" type="error" variant="tonal" density="compact" class="mb-4">{{ loadError }}</v-alert>

    <v-card variant="outlined" :loading="loading" class="mb-4">
      <v-card-title class="d-flex flex-wrap align-center ga-2">
        <v-icon>mdi-creation</v-icon>
        <span>Model provider</span>
        <v-chip size="small" variant="tonal" :color="stateChip.color">{{ stateChip.label }}</v-chip>
      </v-card-title>

      <v-card-text v-if="loaded">
        <v-form ref="formRef" v-model="formValid">
          <v-switch
            v-model="form.enabled"
            color="primary"
            hide-details
            label="Let NetHelper call the model"
            class="mb-2"
          />
          <p class="text-caption text-medium-emphasis mb-4">
            Off stops all AI at once, the Ask panel and calls already running included. Steps fail with the reason instead of
            calling the model.
          </p>

          <v-select
            v-model="form.provider"
            label="Provider"
            :items="AI_PROVIDERS"
            variant="outlined"
            @update:model-value="onProviderChange"
          />
          <v-alert type="info" variant="tonal" density="compact" class="mb-4">
            <template v-if="form.provider === 'anthropic'">
              The data a step sends leaves your network for Anthropic's API. Pick what it may read below.
            </template>
            <template v-else>
              Any server with an OpenAI-compatible <code>/chat/completions</code> API, such as Ollama or vLLM on your own network.
              The model must support JSON schema output.
            </template>
          </v-alert>
          <v-text-field
            v-if="form.provider === 'openai-compatible'"
            v-model="form.baseUrl"
            label="Endpoint URL"
            variant="outlined"
            placeholder="http://ollama:11434/v1"
            :rules="[rules.required, rules.url]"
            hint="Up to and including /v1; NetHelper adds /chat/completions"
            persistent-hint
            class="mb-4"
          />
          <v-text-field
            v-model="form.apiKey"
            :label="form.provider === 'anthropic' ? 'Anthropic API key' : 'API key (optional)'"
            variant="outlined"
            type="password"
            autocomplete="off"
            :hint="keyHint"
            persistent-hint
            class="mb-4"
          />
          <div class="d-flex flex-wrap ga-2">
            <v-combobox
              v-model="form.model"
              label="Main model"
              :items="modelItems"
              variant="outlined"
              :rules="[rules.required]"
              class="ai-wide"
            />
            <v-combobox
              v-model="form.fastModel"
              label="Fast model (optional)"
              :items="modelItems"
              variant="outlined"
              clearable
              hint="A cheaper model a step can choose instead"
              persistent-hint
              class="ai-wide"
            />
            <v-select
              v-if="form.provider === 'anthropic'"
              v-model="form.effort"
              label="Effort"
              :items="AI_EFFORTS"
              variant="outlined"
              hint="How hard the model thinks: higher costs more tokens"
              persistent-hint
              class="ai-narrow"
            />
          </div>
          <v-alert v-if="modelNote" type="info" variant="tonal" density="compact" class="mt-2">{{ modelNote }}</v-alert>

          <v-divider class="my-4" />

          <div class="text-subtitle-2 mb-1">What the model may read</div>
          <p class="text-caption text-medium-emphasis mb-2">
            Steps read through the same tools as an MCP client, limited like an API token. A step's section that needs
            a class not allowed here is left out, and the run says so. Every read is in the audit log.
          </p>
          <v-checkbox
            v-for="dataClass in DATA_CLASSES"
            :key="dataClass.value"
            v-model="form.dataClasses"
            :value="dataClass.value"
            density="compact"
            hide-details
          >
            <template #label>
              <div>
                <div>{{ dataClass.title }}</div>
                <div class="text-caption text-medium-emphasis">{{ classNote(dataClass) }}</div>
              </div>
            </template>
          </v-checkbox>
          <p v-if="!form.dataClasses.length" class="text-caption text-error">Pick at least one.</p>
          <v-switch
            v-model="form.pseudonymize"
            color="primary"
            density="compact"
            hide-details
            class="mt-2"
            label="Hide addresses and usernames from the model"
          />
          <p class="text-caption text-medium-emphasis mb-2">
            MAC and IP addresses, usernames, client hostnames and port owners go out as tokens (MAC#1, IP#2, USER#1)
            and are put back in the answer. Recommended for a cloud model. Device names, port labels and names typed
            into free text, such as a port note, are not hidden.
          </p>
          <v-radio-group v-model="form.scope" density="compact" hide-details class="mt-2">
            <v-radio label="Every device" value="all" />
            <v-radio label="Only devices in these groups" value="groups" :disabled="!groupsStore.sorted.length" />
          </v-radio-group>
          <v-autocomplete
            v-if="form.scope === 'groups'"
            v-model="form.groupIds"
            :items="groupsStore.sorted"
            item-title="name"
            item-value="id"
            label="Device groups"
            multiple
            chips
            closable-chips
            :rules="[(v) => v.length > 0 || 'Pick at least one group']"
            class="mt-2"
          />

          <v-divider class="my-4" />

          <div class="text-subtitle-2 mb-1">Ask panel</div>
          <p class="text-caption text-medium-emphasis mb-2">
            Lets people ask questions about the network from the app bar. The model reads with the asker's own role,
            within the data classes and devices above, and counts against the limits below.
          </p>
          <v-select
            v-model="form.askMinRole"
            :items="AI_ASK_ROLES"
            item-title="title"
            item-value="value"
            label="Who may ask"
            variant="outlined"
            class="ai-wide"
          />

          <v-divider class="my-4" />

          <div class="text-subtitle-2 mb-2">Limits</div>
          <div class="d-flex flex-wrap ga-2">
            <v-text-field
              v-for="field in numberFields"
              :key="field.key"
              v-model="form[field.key]"
              :label="field.label"
              type="number"
              variant="outlined"
              :hint="field.hint"
              persistent-hint
              :rules="[rules.range(field.key, field.optional)]"
              class="ai-narrow mb-2"
            />
          </div>
          <div class="d-flex flex-wrap ga-2">
            <div v-for="budget in budgetFields" :key="budget.key" class="ai-wide">
              <v-text-field
                v-model="form[budget.key]"
                :label="budget.label"
                type="number"
                variant="outlined"
                :disabled="form[budget.off]"
                :placeholder="form[budget.off] ? 'No limit' : ''"
                :persistent-placeholder="form[budget.off]"
                :rules="form[budget.off] ? [] : [rules.range(budget.key)]"
                :hint="budget.hint"
                persistent-hint
              />
              <v-checkbox
                v-model="form[budget.off]"
                :label="budget.offLabel"
                density="compact"
                hide-details
                @update:model-value="(off) => onNoLimit(budget.key, off)"
              />
            </div>
          </div>
          <v-alert v-if="form.noDailyLimit && form.noMonthlyLimit" type="warning" variant="tonal" density="compact" class="mt-2">
            Without a token budget, only the calls per hour hold spending back.
          </v-alert>
        </v-form>

        <v-alert
          v-if="testResult"
          :type="testResult.ok ? 'success' : 'error'"
          variant="tonal"
          density="compact"
          class="mt-4"
          closable
          @click:close="testResult = null"
        >
          <template v-if="testResult.ok">{{ testResult.model }} answered in {{ (testResult.ms / 1000).toFixed(1) }} s.</template>
          <template v-else>{{ testResult.error }}</template>
        </v-alert>
      </v-card-text>

      <v-card-actions v-if="loaded" class="flex-wrap ga-2 px-4 pb-4">
        <v-btn color="primary" variant="flat" :disabled="!canSave" :loading="saving" @click="save">Save</v-btn>
        <v-btn variant="outlined" prepend-icon="mdi-connection" :disabled="!formValid" :loading="testing" @click="test">
          Test
        </v-btn>
        <v-spacer />
        <v-btn v-if="config" color="error" variant="text" prepend-icon="mdi-delete-outline" @click="removeOpen = true">
          Remove
        </v-btn>
      </v-card-actions>
    </v-card>

    <v-card v-if="config" variant="outlined">
      <v-card-title class="d-flex flex-wrap align-center ga-2">
        <v-icon>mdi-counter</v-icon>
        <span>Usage</span>
        <v-spacer />
        <v-btn size="small" variant="text" icon="mdi-refresh" :loading="usageLoading" aria-label="Refresh usage" @click="loadUsage" />
      </v-card-title>
      <v-card-text v-if="usage">
        <v-table density="compact" class="table-stack">
          <tbody>
            <tr>
              <td class="text-medium-emphasis">Today (UTC)</td>
              <td>{{ budgetText(usage.today.tokens, usage.budgets.daily) }} · {{ usage.today.calls }} calls<template v-if="usage.today.failures">, {{ usage.today.failures }} failed</template></td>
            </tr>
            <tr>
              <td class="text-medium-emphasis">This month (UTC)</td>
              <td>{{ budgetText(usage.month.tokens, usage.budgets.monthly) }} · {{ usage.month.calls }} calls</td>
            </tr>
            <tr>
              <td class="text-medium-emphasis">Last hour</td>
              <td>{{ usage.lastHour.calls }} of {{ usage.lastHour.cap }} calls<template v-if="usage.inFlight || usage.waiting"> · {{ usage.inFlight }} running, {{ usage.waiting }} waiting</template></td>
            </tr>
            <tr v-for="row in usage.byModel" :key="row.model">
              <td class="text-medium-emphasis">{{ row.model }}</td>
              <td>{{ row.tokens.toLocaleString() }} tokens this month, {{ row.calls }} calls</td>
            </tr>
          </tbody>
        </v-table>
        <template v-if="usage.spenders?.length">
          <div class="text-subtitle-2 mt-4 mb-1">Who spent it this month</div>
          <v-table density="compact" class="table-stack">
            <thead>
              <tr>
                <th>Automation or person</th>
                <th>Steps or questions</th>
                <th>Tokens</th>
                <th>Today</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in usage.spenders" :key="`${row.source}:${row.id}`">
                <td>{{ spenderText(row) }}</td>
                <td data-label="Steps or questions">{{ row.runs.toLocaleString() }}</td>
                <td data-label="Tokens">{{ row.tokens.toLocaleString() }}</td>
                <td data-label="Today">{{ row.tokensToday.toLocaleString() }} tokens, {{ row.runsToday.toLocaleString() }} run{{ row.runsToday === 1 ? '' : 's' }}</td>
              </tr>
            </tbody>
          </v-table>
          <p v-if="usage.moreSpenders" class="text-caption text-medium-emphasis mt-1 mb-0">And {{ usage.moreSpenders }} more.</p>
        </template>
        <v-alert v-if="usage.lastError" type="warning" variant="tonal" density="compact" class="mt-3">
          Last failure {{ timeAgo(usage.lastError.at) }}: {{ usage.lastError.message }}
        </v-alert>
        <p class="text-caption text-medium-emphasis mt-3 mb-0">
          Tokens are what the provider reported (input and output together), or an estimate for a call that timed out or
          was stopped. A budget is checked before each call, so one call can go past it by its own size.
        </p>
      </v-card-text>
    </v-card>

    <v-dialog v-model="removeOpen" max-width="480">
      <v-card>
        <v-card-title>Remove the AI settings?</v-card-title>
        <v-card-text>
          This deletes the provider, its key and the limits. AI steps fail until a provider is set up again.
          Usage figures are kept.
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="removeOpen = false">Cancel</v-btn>
          <v-btn color="error" variant="flat" :loading="removing" @click="remove">Remove</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import aiSettingsService from '@/services/aiSettings.service'
import { useNotificationsStore } from '@/stores/notifications'
import { useGroupsStore } from '@/stores/groups'
import { timeAgo } from '@/models/activity'
import { DATA_CLASSES } from '@/models/api-tokens'
import { AI_PROVIDERS, ANTHROPIC_MODELS, AI_EFFORTS, AI_LIMITS, AI_ASK_ROLES, budgetText, retentionNote, spenderText } from '@/models/ai'

const notifications = useNotificationsStore()
const groupsStore = useGroupsStore()

const SECRET_MASK = '***'

const config = ref(null)
const defaults = ref(null)
const loaded = ref(false)
const loading = ref(false)
const loadError = ref('')
const saving = ref(false)
const testing = ref(false)
const removing = ref(false)
const removeOpen = ref(false)
const testResult = ref(null)
const usage = ref(null)
const usageLoading = ref(false)
const formRef = ref(null)
const formValid = ref(false)
const form = ref({})
const saved = ref('')

const numberFields = [
  { key: 'maxOutputTokens', label: 'Output tokens per call', hint: 'Includes the model\'s thinking' },
  { key: 'maxContextChars', label: 'Context per call (characters)', hint: 'Data past this is cut' },
  { key: 'timeoutSeconds', label: 'Call timeout (seconds)' },
  { key: 'concurrency', label: 'Calls at once' },
  { key: 'callsPerHour', label: 'Calls per hour' },
  { key: 'automationShare', label: 'Kept for automations (%)', hint: 'Of the budgets and hourly calls: questions can\'t use it' }
]
const BUDGET_HINT = 'Input and output together, reset at midnight UTC'
const budgetFields = [
  { key: 'dailyTokenBudget', label: 'Daily token budget', hint: BUDGET_HINT, off: 'noDailyLimit', offLabel: 'No daily limit' },
  { key: 'monthlyTokenBudget', label: 'Monthly token budget', hint: BUDGET_HINT, off: 'noMonthlyLimit', offLabel: 'No monthly limit' },
  { key: 'askQuestionsPerDay', label: 'Questions a day per person', hint: 'In the Ask panel, admins too', off: 'noAskLimit', offLabel: 'No limit per person' },
  { key: 'automationRunsPerDay', label: 'AI steps a day per automation', hint: 'Each device a run covers counts', off: 'noRunLimit', offLabel: 'No limit per automation' }
]

const rules = {
  required: (v) => !!String(v ?? '').trim() || 'Required',
  url: (v) => /^https?:\/\/[^\s/]+/i.test(String(v || '').trim()) || 'An http:// or https:// URL',
  range: (key, optional) => (v) => {
    if (optional && (v === '' || v == null)) return true
    const [min, max] = AI_LIMITS[key]
    const n = Number(v)
    return (Number.isInteger(n) && n >= min && n <= max) || `${min.toLocaleString()} to ${max.toLocaleString()}`
  }
}

const modelItems = computed(() => (form.value.provider === 'anthropic' ? ANTHROPIC_MODELS.map((m) => m.id) : []))

const modelNote = computed(() => (form.value.provider === 'anthropic' ? retentionNote([form.value.model, form.value.fastModel]) : ''))

const stateChip = computed(() => {
  if (!config.value) return { label: 'Not set up', color: 'grey' }
  return config.value.enabled ? { label: 'On', color: 'success' } : { label: 'Off', color: 'grey' }
})

const keyHint = computed(() => {
  const stored = config.value?.apiKey && form.value.apiKey === SECRET_MASK
  if (stored) return 'Stored. Type a new key to replace it; a new provider or endpoint needs the key again.'
  return form.value.provider === 'anthropic' ? 'From the Anthropic Console (console.anthropic.com)' : 'Sent as a Bearer token, if your endpoint wants one'
})

function classNote(dataClass) {
  if (dataClass.value === 'config') return 'Configuration diffs with secrets removed, only for automations whose owner, and people asking, are operators or admins'
  return dataClass.description
}

function toForm(c, d) {
  const source = c || d || {}
  return {
    enabled: c?.enabled ?? false,
    provider: source.provider || 'anthropic',
    baseUrl: c?.baseUrl || '',
    apiKey: c?.apiKey ? SECRET_MASK : '',
    model: source.model || '',
    fastModel: c ? (c.fastModel || null) : (d?.fastModel || null),
    effort: source.effort || 'medium',
    maxOutputTokens: source.maxOutputTokens,
    maxContextChars: source.maxContextChars,
    timeoutSeconds: source.timeoutSeconds,
    concurrency: source.concurrency,
    callsPerHour: source.callsPerHour,
    dailyTokenBudget: source.dailyTokenBudget ?? '',
    monthlyTokenBudget: source.monthlyTokenBudget ?? '',
    noDailyLimit: Boolean(c) && c.dailyTokenBudget == null,
    noMonthlyLimit: Boolean(c) && c.monthlyTokenBudget == null,
    askQuestionsPerDay: source.askQuestionsPerDay ?? '',
    noAskLimit: Boolean(c) && c.askQuestionsPerDay == null,
    automationRunsPerDay: source.automationRunsPerDay ?? '',
    noRunLimit: Boolean(c) && c.automationRunsPerDay == null,
    automationShare: source.automationShare,
    dataClasses: [...(source.dataClasses || ['inventory', 'network'])],
    scope: c?.deviceScope?.groupIds?.length ? 'groups' : 'all',
    groupIds: [...(c?.deviceScope?.groupIds || [])],
    askMinRole: source.askMinRole || 'operator',
    pseudonymize: source.pseudonymize ?? true
  }
}

function payload() {
  const f = form.value
  const num = (v) => (v === '' || v == null ? null : Number(v))
  return {
    enabled: f.enabled,
    provider: f.provider,
    baseUrl: f.provider === 'openai-compatible' ? f.baseUrl : null,
    apiKey: f.apiKey,
    model: f.model,
    fastModel: f.fastModel || null,
    effort: f.effort,
    maxOutputTokens: num(f.maxOutputTokens),
    maxContextChars: num(f.maxContextChars),
    timeoutSeconds: num(f.timeoutSeconds),
    concurrency: num(f.concurrency),
    callsPerHour: num(f.callsPerHour),
    dailyTokenBudget: f.noDailyLimit ? null : num(f.dailyTokenBudget),
    monthlyTokenBudget: f.noMonthlyLimit ? null : num(f.monthlyTokenBudget),
    askQuestionsPerDay: f.noAskLimit ? null : num(f.askQuestionsPerDay),
    automationRunsPerDay: f.noRunLimit ? null : num(f.automationRunsPerDay),
    automationShare: num(f.automationShare),
    dataClasses: f.dataClasses,
    deviceScope: f.scope === 'groups' ? { groupIds: f.groupIds } : null,
    askMinRole: f.askMinRole,
    pseudonymize: f.pseudonymize
  }
}

const dirty = computed(() => JSON.stringify(payload()) !== saved.value)
const canSave = computed(() => formValid.value && form.value.dataClasses?.length > 0 && (dirty.value || !config.value))

function apply(data) {
  config.value = data.config
  defaults.value = data.defaults
  form.value = toForm(data.config, data.defaults)
  saved.value = JSON.stringify(payload())
  loaded.value = true
}

function onNoLimit(key, off) {
  form.value[key] = off ? '' : (defaults.value?.[key] ?? '')
}

function onProviderChange(provider) {
  // Models of one provider mean nothing to the other.
  form.value.model = provider === 'anthropic' ? (defaults.value?.model || '') : ''
  form.value.fastModel = provider === 'anthropic' ? (defaults.value?.fastModel || null) : null
  testResult.value = null
}

async function load() {
  loading.value = true
  try {
    apply(await aiSettingsService.get())
    loadError.value = ''
    if (config.value) await loadUsage()
  } catch (error) {
    loadError.value = error.userMessage || 'Failed to load the AI settings'
  } finally {
    loading.value = false
  }
}

async function loadUsage() {
  usageLoading.value = true
  try {
    usage.value = await aiSettingsService.usage()
  } catch {
    usage.value = null // the card hides; the settings still work
  } finally {
    usageLoading.value = false
  }
}

async function save() {
  if (!(await formRef.value?.validate())?.valid) return
  saving.value = true
  try {
    apply(await aiSettingsService.save(payload()))
    notifications.showSuccess('AI settings saved')
    await loadUsage()
  } catch (error) {
    notifications.showError(error.userMessage || 'Failed to save the AI settings')
  } finally {
    saving.value = false
  }
}

async function test() {
  testing.value = true
  testResult.value = null
  try {
    testResult.value = await aiSettingsService.test(payload())
    if (config.value) await loadUsage()
  } catch (error) {
    testResult.value = { ok: false, error: error.userMessage || 'The test failed' }
  } finally {
    testing.value = false
  }
}

async function remove() {
  removing.value = true
  try {
    apply(await aiSettingsService.remove())
    usage.value = null
    removeOpen.value = false
    notifications.showSuccess('AI settings removed')
  } catch (error) {
    notifications.showError(error.userMessage || 'Failed to remove the AI settings')
  } finally {
    removing.value = false
  }
}

onMounted(() => {
  groupsStore.ensureGroups().catch(() => {})
  load()
})
</script>

<style scoped lang="scss">
.ai-wide {
  min-width: 240px;
  flex: 2 1 240px;
}
.ai-narrow {
  min-width: 180px;
  flex: 1 1 180px;
}
@media (max-width: $phone-max) {
  .ai-wide,
  .ai-narrow {
    flex-basis: 100%;
  }
}
</style>
