import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'

/**
 * Which item the detail panel shows, kept in the URL (?item=<feed id>): a
 * panel can be linked and survives a reload, and Back returns to what was
 * open before it.
 */
export function useEventDetail() {
  const route = useRoute()
  const router = useRouter()
  const openId = computed(() => (typeof route.query.item === 'string' && route.query.item) || null)

  /** `replace` steps through a list without filling the browser's history. */
  function open(id, { replace = false } = {}) {
    if (id === openId.value) return
    router[replace ? 'replace' : 'push']({ query: { ...route.query, item: id } })
  }
  function close() {
    if (openId.value) router.replace({ query: { ...route.query, item: undefined } })
  }
  return { openId, open, close }
}
