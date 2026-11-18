import { nextTick, onBeforeUnmount, watch } from 'vue'

// Match the workbench dialog's keyboard behavior in shared account/media dialogs.
export function useDialogFocus(root, { open = () => true, busy = () => false, close }) {
  let previousFocus = null
  function restoreFocus() {
    if (previousFocus?.isConnected) previousFocus.focus()
    previousFocus = null
  }
  watch([open, root], async ([visible, element], _, onCleanup) => {
    if (!visible || !element) { restoreFocus(); return }
    let stale = false
    onCleanup(() => { stale = true })
    previousFocus = document.activeElement
    await nextTick()
    if (stale) return
    const first = element.querySelector('[autofocus]')
      || element.querySelector('input:not([type="hidden"]):not(:disabled)')
      || element.querySelector('button:not(:disabled)')
    ;(first || element).focus()
  }, { immediate: true, flush: 'post' })
  onBeforeUnmount(restoreFocus)
  function keydown(event) {
    if (event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.stopPropagation()
      if (!busy()) close()
      return
    }
    if (event.key !== 'Tab' || !root.value) return
    const elements = [...root.value.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[contenteditable="true"],[tabindex="0"]')].filter(element => element.getClientRects().length)
    if (!elements.length) { event.preventDefault(); root.value.focus(); return }
    if (event.shiftKey && (document.activeElement === elements[0] || document.activeElement === root.value)) {
      event.preventDefault(); elements.at(-1).focus()
    } else if (!event.shiftKey && document.activeElement === elements.at(-1)) {
      event.preventDefault(); elements[0].focus()
    }
  }
  return keydown
}
