const cleanup = new WeakMap()

// Keep the original CSS anchors until moved. Store a fraction of the available
// travel so a panel stays reachable when the viewport or its contents resize.
export const vFloatingDrag = {
  mounted(el, { arg, value }) {
    const handle = value ? el.querySelector(value) : el
    const key = 'framemark-floating:' + arg
    const controller = new AbortController()
    const { signal } = controller
    let position
    try {
      const saved = JSON.parse(localStorage.getItem(key))
      if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) position = saved
    } catch { /* Keep the default anchor. */ }
    let drag
    let moved = false
    let offsetX = 0
    let offsetY = 0
    const clamp = n => Math.max(0, Math.min(1, n))

    function place(pointer) {
      const rect = el.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const top = document.documentElement.hasAttribute('data-window-controls') ? 68 : 10
      const width = Math.max(0, window.innerWidth - rect.width - 20)
      const height = Math.max(0, window.innerHeight - rect.height - top - 10)
      if (pointer) {
        position = {
          x: width ? clamp((pointer.clientX - drag.grabX - 10) / width) : position?.x ?? 1,
          y: height ? clamp((pointer.clientY - drag.grabY - top) / height) : position?.y ?? 1,
        }
      }
      if (!position) return
      offsetX += 10 + clamp(position.x) * width - rect.left
      offsetY += Math.min(top, window.innerHeight - rect.height) + clamp(position.y) * height - rect.top
      el.style.translate = `${offsetX}px ${offsetY}px`
    }

    handle.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || drag) return
      moved = false
      const control = event.target.closest('button, a, input, textarea, select, [contenteditable]')
      if (control && control !== handle) return
      const { clientX: x, clientY: y, pointerId: id } = event
      const rect = el.getBoundingClientRect()
      drag = { id, x, y, grabX: x - rect.left, grabY: y - rect.top }
      handle.setPointerCapture(id)
    }, { signal })
    handle.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return
      if (!moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return
      moved = true
      place(event)
    }, { signal })
    handle.addEventListener('lostpointercapture', event => {
      if (drag?.id !== event.pointerId) return
      drag = null
      if (moved && position) localStorage.setItem(key, JSON.stringify(position))
    }, { signal })
    handle.addEventListener('click', event => {
      if (moved && event.detail) {
        event.stopImmediatePropagation()
        event.preventDefault()
      }
    }, { capture: true, signal })

    const restore = () => { if (position) place() }
    const observer = new ResizeObserver(restore)
    observer.observe(el)
    window.addEventListener('resize', restore, { signal })
    cleanup.set(el, () => {
      observer.disconnect()
      controller.abort()
    })
  },
  beforeUnmount(el) {
    cleanup.get(el)?.()
    cleanup.delete(el)
  },
}
