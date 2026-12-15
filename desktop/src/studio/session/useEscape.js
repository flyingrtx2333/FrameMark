// @ts-check
import { onBeforeUnmount, onMounted } from 'vue'

/** @param {() => boolean} dismiss */
export function useEscape(dismiss) {
  /** @param {KeyboardEvent} event */
  function onKey(event) {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    if (dismiss()) event.preventDefault()
  }
  onMounted(() => document.addEventListener('keydown', onKey))
  onBeforeUnmount(() => document.removeEventListener('keydown', onKey))
}
