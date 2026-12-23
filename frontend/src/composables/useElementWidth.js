import { ref, watch, onBeforeUnmount } from 'vue'

/**
 * The width of an element (or a component's root), kept current as it resizes.
 * For a row that must stay on one line: the room it has depends on its card,
 * not only on the window. null until measured, or while the element is absent.
 *
 * @param {import('vue').Ref} target template ref
 */
export function useElementWidth(target) {
  const width = ref(null)
  let observer = null

  const stop = () => {
    observer?.disconnect()
    observer = null
  }

  watch(target, (value) => {
    stop()
    const el = value?.$el || value
    width.value = el?.offsetWidth || null
    if (!el || typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver(() => { width.value = el.offsetWidth || null })
    observer.observe(el)
  }, { immediate: true, flush: 'post' })
  onBeforeUnmount(stop)

  return width
}
