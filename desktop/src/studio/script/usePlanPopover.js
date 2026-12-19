// @ts-check
import { onBeforeUnmount, onMounted } from 'vue'

/**
 * Dismiss a header popover on outside pointer press or Escape.
 * @param {{ value: boolean }} showPlan
 * @param {{ value: HTMLElement | null }} anchor
 */
export function usePlanPopover(showPlan, anchor) {
  /** @param {PointerEvent} event */
  function closeOnOutside(event) {
    if (showPlan.value && anchor.value && !anchor.value.contains(/** @type {Node} */ (event.target))) showPlan.value = false
  }
  /** @param {KeyboardEvent} event */
  function closeOnEscape(event) {
    if (event.key === 'Escape' && showPlan.value) showPlan.value = false
  }
  onMounted(() => {
    document.addEventListener('pointerdown', closeOnOutside)
    document.addEventListener('keydown', closeOnEscape)
  })
  onBeforeUnmount(() => {
    document.removeEventListener('pointerdown', closeOnOutside)
    document.removeEventListener('keydown', closeOnEscape)
  })
}
