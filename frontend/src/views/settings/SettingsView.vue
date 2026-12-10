<template>
  <ErrorBoundary :show-details="isDevelopment">
    <div class="settings-view">
      <v-container fluid class="pa-4">
        <!-- Header Section -->
        <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-6">
          <div>
            <h1 class="text-h4 font-weight-bold mb-1">Settings</h1>
            <p class="text-subtitle-1 text-medium-emphasis mb-0">
              Manage application settings and configurations
            </p>
          </div>
        </div>

        <!-- Settings Tabs -->
        <v-card>
          <v-tabs
            v-model="activeTab"
            bg-color="primary"
            align-tabs="start"
          >
            <v-tab value="credentials">
              <v-icon start>mdi-key-variant</v-icon>
              API Credentials
            </v-tab>
            <v-tab value="alerts">
              <v-icon start>mdi-bell</v-icon>
              Alerts
            </v-tab>
            <v-tab value="mcp">
              <v-icon start>mdi-robot-outline</v-icon>
              MCP Access
            </v-tab>
            <v-tab v-if="authStore.isAdmin" value="notifications">
              <v-icon start>mdi-send</v-icon>
              Notifications
            </v-tab>
            <v-tab v-if="authStore.isAdmin" value="git-mirror">
              <v-icon start>mdi-source-branch</v-icon>
              Git Mirror
            </v-tab>
            <v-tab v-if="authStore.isAdmin" value="app-backup">
              <v-icon start>mdi-backup-restore</v-icon>
              App Backup
            </v-tab>
            <v-tab v-if="authStore.isAdmin" value="data-collection">
              <v-icon start>mdi-database-sync-outline</v-icon>
              Data collection
            </v-tab>
            <v-tab v-if="authStore.isAdmin" value="monitoring">
              <v-icon start>mdi-chart-timeline-variant</v-icon>
              Monitoring
            </v-tab>
            <v-tab v-if="authStore.isAdmin" value="ai">
              <v-icon start>mdi-creation</v-icon>
              AI
            </v-tab>
            <v-tab v-if="canTest" value="testing">
              <v-icon start>mdi-test-tube</v-icon>
              Connection Test
            </v-tab>
          </v-tabs>

          <v-divider></v-divider>

          <v-window v-model="activeTab">
            <!-- API Credentials: what NetHelper signs in to clouds and devices with -->
            <v-window-item value="credentials">
              <v-card-text>
                <!-- Cloud Integrations (Central / Mist / Meraki) -->
                <ErrorBoundary :show-details="isDevelopment">
                  <CloudIntegrations />
                </ErrorBoundary>

                <!-- Divider between sections -->
                <v-divider class="my-8"></v-divider>

                <!-- Device API Credentials Section -->
                <ErrorBoundary :show-details="isDevelopment">
                  <ApiCredentials />
                </ErrorBoundary>
              </v-card-text>
            </v-window-item>

            <!-- Alerts Tab -->
            <v-window-item value="alerts">
              <v-card-text>
                <ErrorBoundary :show-details="isDevelopment">
                  <AlertRules />
                </ErrorBoundary>
              </v-card-text>
            </v-window-item>

            <!-- MCP Access: API tokens for AI assistants that read NetHelper over
                 MCP, every role. Not the AI tab (NetHelper calling a model). -->
            <v-window-item value="mcp">
              <v-card-text>
                <ErrorBoundary :show-details="isDevelopment">
                  <ApiTokenSettings />
                </ErrorBoundary>
              </v-card-text>
            </v-window-item>

            <!-- Email / webhook channels for alerts (admin only, like its API) -->
            <v-window-item v-if="authStore.isAdmin" value="notifications">
              <v-card-text>
                <ErrorBoundary :show-details="isDevelopment">
                  <NotificationChannels />
                </ErrorBoundary>
              </v-card-text>
            </v-window-item>

            <!-- Configuration backup Git mirror (admin only, like its API) -->
            <v-window-item v-if="authStore.isAdmin" value="git-mirror">
              <v-card-text>
                <ErrorBoundary :show-details="isDevelopment">
                  <GitBackupSettings />
                </ErrorBoundary>
              </v-card-text>
            </v-window-item>

            <!-- Backups of NetHelper itself (admin only, like its API) -->
            <v-window-item v-if="authStore.isAdmin" value="app-backup">
              <v-card-text>
                <ErrorBoundary :show-details="isDevelopment">
                  <AppBackupSettings />
                </ErrorBoundary>
              </v-card-text>
            </v-window-item>

            <!-- Background collectors: Port Identity (admin only, like its API) -->
            <v-window-item v-if="authStore.isAdmin" value="data-collection">
              <v-card-text>
                <ErrorBoundary :show-details="isDevelopment">
                  <DataCollectionSettings />
                </ErrorBoundary>
              </v-card-text>
            </v-window-item>

            <!-- Monitoring tools: metrics export opt-in, device links (admin saves; the API reads for every role) -->
            <v-window-item v-if="authStore.isAdmin" value="monitoring">
              <v-card-text>
                <ErrorBoundary :show-details="isDevelopment">
                  <MonitoringSettings />
                </ErrorBoundary>
              </v-card-text>
            </v-window-item>

            <!-- LLM provider for automation AI steps (admin only, like its API) -->
            <v-window-item v-if="authStore.isAdmin" value="ai">
              <v-card-text>
                <ErrorBoundary :show-details="isDevelopment">
                  <AiSettings />
                </ErrorBoundary>
              </v-card-text>
            </v-window-item>

            <!-- Manual connection test (POST /device-api/test-manual is operator+) -->
            <v-window-item v-if="canTest" value="testing">
              <v-card-text>
                <ErrorBoundary :show-details="isDevelopment">
                  <DeviceApiTestingView />
                </ErrorBoundary>
              </v-card-text>
            </v-window-item>
          </v-window>
        </v-card>
      </v-container>
    </div>
  </ErrorBoundary>
</template>

<script setup>
import { ref, watch, onMounted, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ErrorBoundary from '@/components/common/ErrorBoundary.vue'
import CloudIntegrations from '@/components/settings/CloudIntegrations.vue'
import GitBackupSettings from '@/components/settings/GitBackupSettings.vue'
import ApiCredentials from '@/components/settings/ApiCredentials.vue'
import AlertRules from '@/components/settings/AlertRules.vue'
import NotificationChannels from '@/components/settings/NotificationChannels.vue'
import AppBackupSettings from '@/components/settings/AppBackupSettings.vue'
import DataCollectionSettings from '@/components/settings/DataCollectionSettings.vue'
import MonitoringSettings from '@/components/settings/MonitoringSettings.vue'
import ApiTokenSettings from '@/components/settings/ApiTokenSettings.vue'
import AiSettings from '@/components/settings/AiSettings.vue'
import DeviceApiTestingView from '@/views/settings/DeviceApiTestingView.vue'
import { useAuthStore } from '@/stores/auth'
import debugLog, { DebugCategory } from '@/utils/debug'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const isDevelopment = computed(() => import.meta.env.DEV)

const canTest = computed(() => ['admin', 'operator'].includes(authStore.userRole))

// Active tab state - defaults to 'credentials' or route query param (an old
// or unavailable tab, e.g. the removed General/Advanced, falls back)
const tabs = computed(() => [
  'credentials', 'alerts', 'mcp',
  ...(authStore.isAdmin ? ['notifications', 'git-mirror', 'app-backup', 'data-collection', 'monitoring', 'ai'] : []),
  ...(canTest.value ? ['testing'] : [])
])
// Renamed tabs keep their old links working
const RENAMED_TABS = { 'api-tokens': 'mcp' }
const requestedTab = RENAMED_TABS[route.query.tab] || route.query.tab
const activeTab = ref(tabs.value.includes(requestedTab) ? requestedTab : 'credentials')

// Watch for tab changes and update URL
const updateUrlTab = (tab) => {
  if (route.query.tab !== tab) {
    router.replace({ query: { tab } })
  }
}

// Update URL when tab changes
watch(() => activeTab.value, (newTab) => {
  updateUrlTab(newTab)
  debugLog.progress(DebugCategory.SETTINGS, `Switched to ${newTab} tab`)
})

onMounted(() => {
  if (RENAMED_TABS[route.query.tab]) updateUrlTab(activeTab.value)
  debugLog.progress(DebugCategory.SETTINGS, 'Settings view mounted', { activeTab: activeTab.value })
})
</script>

<style scoped>
.settings-view {
  background-color: rgb(var(--v-theme-background));
  min-height: 100vh;
}

/* Fix tab text visibility - ensure active tab text is visible */
:deep(.v-tab.v-tab--selected) {
  color: white !important;
}

:deep(.v-tab) {
  color: rgba(255, 255, 255, 0.7);
}

:deep(.v-tab:hover) {
  color: rgba(255, 255, 255, 0.9);
}
</style>
