import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import monitoringService from '@/services/monitoring.service'

/**
 * Settings → Monitoring, shared by the device page (links), the token dialog
 * (is the metrics class offered?) and the Settings card. Loaded once per
 * session; a save replaces it.
 */
export const useMonitoringStore = defineStore('monitoring', () => {
  const config = ref(null)
  let pending = null

  const metricsActive = computed(() => Boolean(config.value?.metricsActive))
  const deviceLinks = computed(() => config.value?.deviceLinks || [])

  async function load ({ force = false } = {}) {
    if (config.value && !force) return config.value
    if (!pending) {
      pending = monitoringService.get()
        .then((data) => { config.value = data; return data })
        .finally(() => { pending = null })
    }
    return pending
  }

  async function save (changes) {
    config.value = await monitoringService.save(changes)
    return config.value
  }

  function reset () {
    config.value = null
  }

  return { config, metricsActive, deviceLinks, load, save, reset }
})
