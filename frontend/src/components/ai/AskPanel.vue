<template>
  <v-navigation-drawer
    v-model="store.open"
    location="right"
    temporary
    :width="Math.min(440, width)"
    class="ask-panel"
  >
    <div class="d-flex flex-column fill-height">
      <div class="d-flex align-center px-4 py-2 ga-2">
        <v-icon color="primary-text">mdi-creation</v-icon>
        <span class="text-subtitle-1 font-weight-medium">Ask</span>
        <v-chip size="x-small" variant="outlined" label>Experimental</v-chip>
        <v-spacer />
        <v-btn
          v-if="store.entries.length && !store.running"
          icon="mdi-broom"
          variant="text"
          size="small"
          title="Start over"
          @click="store.clear()"
        />
        <v-btn icon="mdi-close" variant="text" size="small" title="Close" @click="store.open = false" />
      </div>
      <v-divider />

      <div ref="scroller" class="flex-grow-1 overflow-y-auto px-4 py-3">
        <p v-if="!store.entries.length" class="text-body-2 text-medium-emphasis">
          Ask about your network: what is down and why, where a device is plugged in, what changed
          before an alert. The AI provider in Settings → AI looks it up with NetHelper's read-only
          tools, as you: it sees only what your role and Settings → AI allow, and it changes nothing.
          Answers can be wrong; check what matters.
        </p>
        <div v-for="entry in store.entries" :key="entry.id" class="mb-4">
          <div class="ask-question text-body-2 mb-2">
            {{ entry.question }}
            <div v-if="entry.deviceName" class="text-caption text-medium-emphasis">About {{ entry.deviceName }}</div>
          </div>
          <div v-if="entry.status === 'running'" class="text-body-2">
            <v-progress-linear indeterminate color="primary" class="mb-2" />
            <div class="text-caption text-medium-emphasis">
              {{ entry.tools.length ? `Looking at: ${toolTrailText(entry.tools)}` : 'Thinking…' }}
            </div>
            <v-btn size="small" variant="text" prepend-icon="mdi-stop" class="mt-1" :loading="stopping" @click="stop">Stop</v-btn>
          </div>
          <div v-else-if="entry.status === 'done'" class="text-body-2">
            <p class="ask-answer mb-1">{{ entry.answer?.text }}</p>
            <div class="text-caption text-medium-emphasis">
              Confidence: {{ entry.answer?.confidence }}
              <span v-if="entry.tools?.length"> · Looked at: {{ toolTrailText(entry.tools) }}</span>
              <span v-if="entry.ai"> · {{ aiRunText(entry.ai) }}</span>
            </div>
          </div>
          <v-alert
            v-else
            :type="entry.status === 'cancelled' ? 'info' : 'error'"
            variant="tonal"
            density="compact"
          >
            {{ entry.status === 'cancelled' ? 'Stopped.' : entry.error }}
          </v-alert>
        </div>
      </div>

      <v-divider />
      <div class="px-4 py-3">
        <v-chip
          v-if="contextDevice"
          size="small"
          :variant="useContext ? 'tonal' : 'outlined'"
          :prepend-icon="useContext ? 'mdi-check' : 'mdi-router-network'"
          class="mb-2"
          :title="useContext ? 'The question is about this device. Click to ask without it.' : 'Click to ask about this device'"
          @click="useContext = !useContext"
        >
          {{ contextDevice.name }}
        </v-chip>
        <v-textarea
          v-model="question"
          :disabled="!!store.running"
          placeholder="Why is core-sw-1 flapping?"
          variant="outlined"
          density="compact"
          rows="2"
          auto-grow
          max-rows="6"
          :counter="AI_ASK.MAX_QUESTION_CHARS"
          :rules="[(v) => !v || v.length <= AI_ASK.MAX_QUESTION_CHARS || 'Too long']"
          hide-details="auto"
          @keydown.enter.exact.prevent="submit"
        />
        <div class="d-flex align-center mt-2">
          <span class="text-caption text-medium-emphasis">
            <template v-if="fewLeft">{{ left ? `${left} question${left === 1 ? '' : 's'} left today` : 'No questions left today (starts over at midnight UTC)' }}</template>
            <template v-else>Enter to ask, Shift+Enter for a new line</template>
          </span>
          <v-spacer />
          <v-btn
            color="primary"
            prepend-icon="mdi-send"
            :disabled="!canAsk"
            :loading="sending"
            @click="submit"
          >
            Ask
          </v-btn>
        </div>
      </div>
    </div>
  </v-navigation-drawer>
</template>

<script setup>
import { ref, computed, watch, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import { useDisplay } from 'vuetify'
import { useAskStore } from '@/stores/ask'
import { useDevicesStore } from '@/stores/devices'
import { useNotificationsStore } from '@/stores/notifications'
import { AI_ASK, aiRunText, toolTrailText } from '@/models/ai'

const store = useAskStore()
const devicesStore = useDevicesStore()
const notifications = useNotificationsStore()
const route = useRoute()
const { width } = useDisplay()

const question = ref('')
const sending = ref(false)
const stopping = ref(false)
const useContext = ref(true)
const scroller = ref(null)

// The device page the panel was opened on, offered as the question's subject.
const contextDevice = computed(() => {
  if (route.name !== 'DeviceDetail') return null
  const id = String(route.params.id)
  const row = devicesStore.devices.find((d) => d.id === id)
  return { id, name: row?.name || 'This device' }
})
watch(contextDevice, () => { useContext.value = true })

// Settings → AI's questions a day per person; mentioned once it gets close.
const left = computed(() => store.availability?.questionsLeft ?? null)
const fewLeft = computed(() => left.value !== null && left.value <= 5)

const canAsk = computed(() => {
  const text = question.value.trim()
  return !!text && text.length <= AI_ASK.MAX_QUESTION_CHARS && !store.running && !sending.value
})

async function submit() {
  if (!canAsk.value) return
  sending.value = true
  try {
    await store.ask(question.value.trim(), useContext.value ? contextDevice.value : null)
    question.value = ''
  } catch (error) {
    notifications.showError(error.userMessage || error.message || 'Failed to ask')
  } finally {
    sending.value = false
  }
}

async function stop() {
  stopping.value = true
  try {
    await store.stop()
  } catch (error) {
    notifications.showError(error.userMessage || error.message || 'Failed to stop')
  } finally {
    stopping.value = false
  }
}

// Keep the newest answer in view.
watch(() => store.entries.map((e) => `${e.id}:${e.status}:${e.tools?.length}`).join(), async () => {
  await nextTick()
  if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight
})
</script>

<style scoped>
.ask-question {
  background: rgba(var(--v-theme-primary), 0.08);
  border-radius: 8px;
  padding: 8px 12px;
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.ask-answer {
  white-space: pre-line;
  overflow-wrap: anywhere;
}
</style>
