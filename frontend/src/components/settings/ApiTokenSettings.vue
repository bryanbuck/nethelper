<template>
  <div>
    <div class="d-flex align-center flex-wrap ga-2 mb-2">
      <div class="flex-grow-1">
        <div class="text-h6">MCP access for AI assistants</div>
        <p class="text-body-2 text-medium-emphasis mb-0">
          An API token lets an AI assistant that speaks MCP (Claude Desktop, Claude Code and others) read NetHelper as you,
          with no more than your role. It can only read, only the kinds of data you tick, and only the devices you pick.
          NetHelper never gives out credentials or passwords. A token works for NetHelper's MCP server and, with the
          Metrics class, for the <span class="font-mono">/metrics</span> endpoint a monitoring tool such as Prometheus or
          Zabbix reads; never for signing in or for the REST API.
        </p>
      </div>
      <v-btn color="primary" prepend-icon="mdi-plus" @click="openCreate">New token</v-btn>
    </div>

    <v-alert v-if="loadError" type="error" variant="tonal" class="mb-4">{{ loadError }}</v-alert>

    <div class="text-subtitle-1 font-weight-medium mt-4 mb-1">Your tokens</div>
    <v-table class="table-stack mb-6">
      <thead>
        <tr>
          <th>Name</th>
          <th>Role</th>
          <th>Data</th>
          <th>Devices</th>
          <th>Expires</th>
          <th>Last used</th>
          <th />
        </tr>
      </thead>
      <tbody>
        <tr v-if="loading && !tokens.length">
          <td colspan="7" class="text-center py-6"><v-progress-circular indeterminate size="24" /></td>
        </tr>
        <tr v-else-if="!tokens.length">
          <td colspan="7" class="text-center text-medium-emphasis py-6">You have no API tokens.</td>
        </tr>
        <tr v-for="token in tokens" :key="token.id">
          <td class="py-2">
            <div class="font-weight-medium">{{ token.name }}</div>
            <div class="text-caption text-medium-emphasis font-mono">{{ tokenLabel(token) }}</div>
          </td>
          <td data-label="Role" class="text-no-wrap">{{ roleTitle(token.role) }}</td>
          <td data-label="Data"><ClassChips :token="token" :owner-role="authStore.userRole" /></td>
          <td data-label="Devices">{{ scopeText(token) }}</td>
          <td data-label="Expires" class="text-no-wrap">
            <span :class="expiryInfo(token).color && `text-${expiryInfo(token).color}`">{{ expiryInfo(token).text }}</span>
          </td>
          <td data-label="Last used" class="text-no-wrap">
            {{ token.lastUsedAt ? timeAgo(token.lastUsedAt) : 'Never' }}
            <div v-if="token.lastUsedIp" class="text-caption text-medium-emphasis">from {{ token.lastUsedIp }}</div>
          </td>
          <td class="text-right">
            <v-btn icon="mdi-delete" variant="text" size="small" color="error" :aria-label="`Revoke ${token.name}`" @click="revokeTarget = token" />
          </td>
        </tr>
      </tbody>
    </v-table>

    <template v-if="authStore.isAdmin">
      <div class="text-subtitle-1 font-weight-medium mb-1">
        All tokens
        <v-chip size="small" variant="tonal" label prepend-icon="mdi-shield-account" class="ml-2 align-middle">Admin only</v-chip>
      </div>
      <p class="text-body-2 text-medium-emphasis">
        Every user's tokens, shown to admins only. Revoke any of them, or change what one may read; Configuration can be granted only here.
        Resetting a user's password revokes all of their tokens.
      </p>
      <v-table class="table-stack">
        <thead>
          <tr>
            <th>Owner</th>
            <th>Name</th>
            <th>Role</th>
            <th>Data</th>
            <th>Expires</th>
            <th>Last used</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr v-if="!allTokens.length">
            <td colspan="7" class="text-center text-medium-emphasis py-6">No user has an API token.</td>
          </tr>
          <tr v-for="token in allTokens" :key="token.id">
            <td class="py-2">
              <div>{{ token.user?.name }}</div>
              <div class="text-caption text-medium-emphasis">{{ token.user?.email }}</div>
            </td>
            <td data-label="Name">
              <div>{{ token.name }}</div>
              <div class="text-caption text-medium-emphasis font-mono">{{ tokenLabel(token) }}</div>
            </td>
            <td data-label="Role" class="text-no-wrap">{{ roleTitle(token.role) }}</td>
            <td data-label="Data"><ClassChips :token="token" :owner-role="token.user?.role" /></td>
            <td data-label="Expires" class="text-no-wrap">
              <span :class="expiryInfo(token).color && `text-${expiryInfo(token).color}`">{{ expiryInfo(token).text }}</span>
            </td>
            <td data-label="Last used" class="text-no-wrap">
              {{ token.lastUsedAt ? timeAgo(token.lastUsedAt) : 'Never' }}
              <div v-if="token.lastUsedIp" class="text-caption text-medium-emphasis">from {{ token.lastUsedIp }}</div>
            </td>
            <td class="text-right text-no-wrap">
              <v-btn icon="mdi-pencil" variant="text" size="small" :aria-label="`Change what ${token.name} may read`" @click="openClasses(token)" />
              <v-btn icon="mdi-delete" variant="text" size="small" color="error" :aria-label="`Revoke ${token.name}`" @click="revokeTarget = token" />
            </td>
          </tr>
        </tbody>
      </v-table>
    </template>

    <!-- Create -->
    <v-dialog v-model="createOpen" max-width="600" :fullscreen="$vuetify.display.xs">
      <v-card>
        <v-card-title>New API token</v-card-title>
        <v-card-text>
          <v-form ref="createForm" @submit.prevent="create">
            <v-text-field
              v-model="form.name"
              label="Name"
              hint="Where you'll use it, e.g. Claude Desktop on my laptop"
              persistent-hint
              :counter="MAX_NAME_LENGTH"
              :rules="[nameRule]"
              class="mb-3"
              autofocus
            />
            <div class="d-flex flex-wrap ga-3 mb-2">
              <v-select v-model="form.role" :items="roleOptions" label="Role" class="field-half" hide-details />
              <v-select v-model="form.expiresInDays" :items="EXPIRY_OPTIONS" label="Expires after" class="field-half" hide-details />
            </div>
            <div class="text-subtitle-2 mt-4">What it may read</div>
            <v-checkbox
              v-for="dataClass in creatableClasses"
              :key="dataClass.value"
              v-model="form.dataClasses"
              :value="dataClass.value"
              density="compact"
              hide-details
            >
              <template #label>
                <div>
                  <div>{{ dataClass.title }}</div>
                  <div class="text-caption text-medium-emphasis">{{ dataClass.description }}</div>
                </div>
              </template>
            </v-checkbox>
            <p v-if="!form.dataClasses.length" class="text-caption text-error">Pick at least one.</p>
            <p v-if="!monitoring.metricsActive" class="text-caption text-medium-emphasis mt-1">
              Metrics for monitoring tools are turned off.
              <template v-if="authStore.isAdmin">Turn them on in <router-link to="/settings?tab=monitoring">Settings → Monitoring</router-link>.</template>
              <template v-else>An admin can turn them on in Settings → Monitoring.</template>
            </p>
            <div class="text-subtitle-2 mt-4">Devices</div>
            <v-radio-group v-model="form.scope" density="compact" hide-details>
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
          </v-form>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="createOpen = false">Cancel</v-btn>
          <v-btn color="primary" :loading="creating" :disabled="!form.dataClasses.length" @click="create">Create</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- The token, once -->
    <v-dialog :model-value="!!created" max-width="600" persistent :fullscreen="$vuetify.display.xs">
      <v-card>
        <v-card-title>Copy your token now</v-card-title>
        <v-card-text>
          <v-alert type="warning" variant="tonal" density="compact" class="mb-4">
            This is the only time NetHelper shows it. Keep it like a password: anyone who has it can read what it allows
            until it expires or you revoke it.
          </v-alert>
          <v-text-field
            :model-value="created?.token"
            label="Token"
            readonly
            class="font-mono"
            hide-details
            append-inner-icon="mdi-content-copy"
            @click:append-inner="copyToken"
          />
          <template v-if="setup.length">
            <div class="text-subtitle-2 mt-5 mb-1">Add it to your AI assistant</div>
            <p class="text-body-2 text-medium-emphasis mb-2">
              NetHelper's MCP server is <span class="font-mono">{{ endpoint }}</span>. The address your assistant uses must
              reach this NetHelper; see the MCP setup guide in the docs.
            </p>
            <v-expansion-panels variant="accordion">
              <v-expansion-panel v-for="item in setup" :key="item.key" :title="item.title">
                <v-expansion-panel-text>
                  <pre class="setup-snippet font-mono text-body-2">{{ item.text }}</pre>
                  <v-btn size="small" variant="text" prepend-icon="mdi-content-copy" class="mt-1" @click="copyText(item.text)">
                    Copy
                  </v-btn>
                </v-expansion-panel-text>
              </v-expansion-panel>
            </v-expansion-panels>
          </template>
          <template v-if="scrapeSetup.length">
            <div class="text-subtitle-2 mt-5 mb-1">Add it to your monitoring tool</div>
            <p class="text-body-2 text-medium-emphasis mb-2">
              NetHelper's metrics are at <span class="font-mono">{{ scrapeEndpoint }}</span>, in the Prometheus text format;
              see the metrics guide in the docs.
            </p>
            <v-expansion-panels variant="accordion">
              <v-expansion-panel v-for="item in scrapeSetup" :key="item.key" :title="item.title">
                <v-expansion-panel-text>
                  <pre class="setup-snippet font-mono text-body-2">{{ item.text }}</pre>
                  <v-btn size="small" variant="text" prepend-icon="mdi-content-copy" class="mt-1" @click="copyText(item.text)">
                    Copy
                  </v-btn>
                </v-expansion-panel-text>
              </v-expansion-panel>
            </v-expansion-panels>
          </template>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn color="primary" @click="created = null">Done</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Admin: data classes -->
    <v-dialog :model-value="!!classesTarget" max-width="560" :fullscreen="$vuetify.display.xs" @update:model-value="classesTarget = null">
      <v-card>
        <v-card-title>What {{ classesTarget?.name }} may read</v-card-title>
        <v-card-text>
          <v-checkbox
            v-for="dataClass in grantableClasses"
            :key="dataClass.value"
            v-model="classesValue"
            :value="dataClass.value"
            density="compact"
            hide-details
          >
            <template #label>
              <div>
                <div>{{ dataClass.title }}</div>
                <div class="text-caption text-medium-emphasis">{{ dataClass.description }}</div>
              </div>
            </template>
          </v-checkbox>
          <p v-if="classesTarget && classesValue.includes('config') && inactiveClasses({ ...classesTarget, dataClasses: classesValue }, classesTarget.user?.role).length" class="text-caption text-warning mt-2">
            This token's role can't read configurations, so Configuration will have no effect.
          </p>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="classesTarget = null">Cancel</v-btn>
          <v-btn color="primary" :loading="savingClasses" :disabled="!classesValue.length" @click="saveClasses">Save</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Revoke -->
    <v-dialog :model-value="!!revokeTarget" max-width="440" @update:model-value="revokeTarget = null">
      <v-card>
        <v-card-title>Revoke token</v-card-title>
        <v-card-text>
          Revoke <strong>{{ revokeTarget?.name }}</strong>? Anything using it stops working at once.
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="revokeTarget = null">Cancel</v-btn>
          <v-btn color="error" :loading="revoking" @click="revoke">Revoke</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, h } from 'vue'
import { VChip } from 'vuetify/components'
import apiTokenService from '@/services/apiTokens.service'
import { useAuthStore } from '@/stores/auth'
import { useGroupsStore } from '@/stores/groups'
import { useNotificationsStore } from '@/stores/notifications'
import { useMonitoringStore } from '@/stores/monitoring'
import { timeAgo } from '@/models/activity'
import {
  DATA_CLASSES, SELF_SERVICE_DATA_CLASSES, DEFAULT_DATA_CLASSES, DEFAULT_EXPIRY_DAYS, EXPIRY_OPTIONS, MAX_NAME_LENGTH,
  rolesUpTo, roleTitle, classTitle, tokenLabel, inactiveClasses, expiryInfo, mcpEndpoint, mcpSetup,
  metricsEndpoint, metricsSetup, opensMcp
} from '@/models/api-tokens'

const authStore = useAuthStore()
const groupsStore = useGroupsStore()
const notifications = useNotificationsStore()
const monitoring = useMonitoringStore()

// One chip per data class; a class with no effect is struck through.
const ClassChips = (props) => {
  const inactive = inactiveClasses(props.token, props.ownerRole)
  return h('div', { class: 'd-flex flex-wrap ga-1 py-1' }, (props.token.dataClasses || []).map((c) => h(VChip, {
    size: 'x-small',
    variant: 'tonal',
    class: inactive.includes(c) ? 'text-decoration-line-through' : undefined,
    title: inactive.includes(c) ? 'No effect: this role can\'t read configurations' : undefined
  }, () => classTitle(c))))
}
ClassChips.props = ['token', 'ownerRole']

const tokens = ref([])
const allTokens = ref([])
const loading = ref(false)
const loadError = ref(null)

const roleOptions = computed(() => rolesUpTo(authStore.userRole))
// The metrics class only while an admin allows metrics export (Settings →
// Monitoring); a token that already has it keeps it in the admin's dialog.
const metricsOffered = (classes = []) => monitoring.metricsActive || classes.includes('metrics')
const creatableClasses = computed(() => DATA_CLASSES.filter((c) => (authStore.isAdmin || SELF_SERVICE_DATA_CLASSES.includes(c.value))
  && (c.value !== 'metrics' || metricsOffered())))
const grantableClasses = computed(() => DATA_CLASSES.filter((c) => c.value !== 'metrics' || metricsOffered(classesTarget.value?.dataClasses)))

const groupName = (id) => groupsStore.byId.get(id)?.name || 'a deleted group'
function scopeText (token) {
  const ids = token.deviceScope?.groupIds
  if (!ids) return 'Every device'
  return ids.map(groupName).join(', ')
}

async function load () {
  loading.value = true
  loadError.value = null
  try {
    const [own, all] = await Promise.all([
      apiTokenService.list(),
      authStore.isAdmin ? apiTokenService.listAll() : Promise.resolve([])
    ])
    tokens.value = own
    allTokens.value = all
  } catch (error) {
    loadError.value = error.userMessage || error.message || 'Could not load API tokens'
  } finally {
    loading.value = false
  }
}

// Create
const createOpen = ref(false)
const createForm = ref(null)
const creating = ref(false)
const created = ref(null)
const form = ref({})
const nameRule = (v) => (!!v?.trim() && v.trim().length <= MAX_NAME_LENGTH) || `A name of 1 to ${MAX_NAME_LENGTH} characters`

function openCreate () {
  form.value = {
    name: '',
    role: authStore.userRole,
    expiresInDays: DEFAULT_EXPIRY_DAYS,
    dataClasses: [...DEFAULT_DATA_CLASSES],
    scope: 'all',
    groupIds: []
  }
  createOpen.value = true
  groupsStore.ensureGroups().catch(() => {})
}

async function create () {
  const { valid } = await createForm.value.validate()
  if (!valid || !form.value.dataClasses.length) return
  creating.value = true
  try {
    const { name, role, expiresInDays, dataClasses, scope, groupIds } = form.value
    created.value = await apiTokenService.create({
      name: name.trim(),
      role,
      expiresInDays,
      dataClasses,
      deviceScope: scope === 'groups' ? { groupIds } : null
    })
    createOpen.value = false
    notifications.showSuccess(`Token "${created.value.name}" created`)
    await load()
  } catch (error) {
    notifications.showError(error.userMessage || error.message || 'Could not create the token')
  } finally {
    creating.value = false
  }
}

const endpoint = mcpEndpoint(window.location.origin)
const setup = computed(() => (created.value && opensMcp(created.value.dataClasses) ? mcpSetup(endpoint, created.value.token) : []))
const scrapeEndpoint = metricsEndpoint(window.location.origin)
const scrapeSetup = computed(() => (created.value?.dataClasses?.includes('metrics') ? metricsSetup(scrapeEndpoint, created.value.token) : []))

async function copyText (text, what = 'Copied') {
  try {
    await navigator.clipboard.writeText(text)
    notifications.showSuccess(what)
  } catch {
    notifications.showWarning('Copy failed: select the text and copy it yourself')
  }
}
const copyToken = () => copyText(created.value.token, 'Token copied')

// Admin: data classes
const classesTarget = ref(null)
const classesValue = ref([])
const savingClasses = ref(false)
function openClasses (token) {
  classesTarget.value = token
  classesValue.value = [...(token.dataClasses || [])]
}
async function saveClasses () {
  savingClasses.value = true
  try {
    await apiTokenService.setDataClasses(classesTarget.value.id, classesValue.value)
    notifications.showSuccess(`Saved what "${classesTarget.value.name}" may read`)
    classesTarget.value = null
    await load()
  } catch (error) {
    notifications.showError(error.userMessage || error.message || 'Could not save')
  } finally {
    savingClasses.value = false
  }
}

// Revoke
const revokeTarget = ref(null)
const revoking = ref(false)
async function revoke () {
  revoking.value = true
  const { id, name } = revokeTarget.value
  try {
    await apiTokenService.revoke(id)
    notifications.showSuccess(`Token "${name}" revoked`)
    revokeTarget.value = null
    await load()
  } catch (error) {
    notifications.showError(error.userMessage || error.message || 'Could not revoke the token')
  } finally {
    revoking.value = false
  }
}

onMounted(() => {
  load()
  groupsStore.ensureGroups().catch(() => {})
  monitoring.load().catch(() => {})
})
</script>

<style scoped>
.font-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.setup-snippet {
  white-space: pre-wrap;
  word-break: break-all;
  padding: 8px;
  border-radius: 4px;
  background: rgba(var(--v-theme-on-surface), 0.05);
}
.field-half {
  flex: 1 1 200px;
}
</style>
