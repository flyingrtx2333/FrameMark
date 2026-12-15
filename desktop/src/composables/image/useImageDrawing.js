export function useImageDrawing(
  { canvas, layers, activeId, activeLayer, width, height, error, editing, selection, lastSelection },
  { checkpoint, createLayer, draw },
  {
    tool,
    menu,
    toolMenu,
    zoom,
    foreground,
    brushSize,
    text,
    fontSize,
    pan,
    background,
    selectionMode,
    shapeMode,
    tolerance,
    brushMode,
    cloneOrigin,
  },
  {
    props,
    viewport,
    imageCache,
    localPixels,
    selectionPixels,
    localSelectionMask,
    removeConnectedBackground,
    objectSelection,
    fillConnectedRegion,
    exportImage,
  },
) {
  let gesture = null

  function point(event) {
    const rect = canvas.value.getBoundingClientRect()
    return {
      x: ((event.clientX - rect.left) * width.value) / rect.width,
      y: ((event.clientY - rect.top) * height.value) / rect.height,
    }
  }

  async function pointerDown(event) {
    if (props.busy || editing.value) return
    const p = point(event)
    viewport.value.setPointerCapture(event.pointerId)
    menu.value = ''
    toolMenu.value = ''
    if (tool.value === 'ai') {
      await exportImage('ai')
      return
    }
    if (tool.value === 'hand') {
      gesture = { type: 'pan', start: { x: event.clientX, y: event.clientY }, origin: { ...pan.value } }
      return
    }
    if (tool.value === 'zoom') {
      zoom.value = Math.min(4, zoom.value * 1.2)
      return
    }
    if (tool.value === 'eyedropper') {
      try {
        const pixel = canvas.value.getContext('2d').getImageData(p.x, p.y, 1, 1).data
        foreground.value =
          '#' +
          [...pixel]
            .slice(0, 3)
            .map((value) => value.toString(16).padStart(2, '0'))
            .join('')
      } catch (reason) {
        error.value = reason.message
      }
      return
    }
    if (tool.value === 'wand' && !['object', 'quick'].includes(brushMode.value)) {
      await removeConnectedBackground(p)
      return
    }
    if (tool.value === 'wand' && brushMode.value === 'quick') {
      await startQuickSelection(p, event.shiftKey)
      return
    }
    if (tool.value === 'dodge' || tool.value === 'heal') {
      await startRetouch(p, event)
      return
    }
    if (tool.value === 'fill') {
      await fillConnectedRegion(p)
      return
    }
    if (tool.value === 'select' && selectionMode.value === 'polygon') {
      if (!selection.value?.points || selection.value.closed)
        selection.value = { x: p.x, y: p.y, width: 0, height: 0, kind: 'polygon', points: [] }
      selection.value.points.push(p)
      if (event.detail === 2 && selection.value.points.length >= 3) selection.value.closed = true
      const xs = selection.value.points.map((v) => v.x),
        ys = selection.value.points.map((v) => v.y)
      Object.assign(selection.value, {
        x: Math.min(...xs),
        y: Math.min(...ys),
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys),
      })
      return
    }
    if (tool.value === 'crop' || tool.value === 'select' || tool.value === 'wand') {
      lastSelection.value = selection.value
      selection.value = {
        x: p.x,
        y: p.y,
        width: 0,
        height: 0,
        kind: tool.value === 'select' ? selectionMode.value : 'rectangle',
      }
      gesture = { type: 'selection', start: p }
      return
    }
    if (activeLayer.value?.locked) {
      error.value = '当前图层已锁定'
      return
    }
    checkpoint()
    if (tool.value === 'text') {
      createLayer('text', {
        name: text.value,
        text: text.value,
        color: foreground.value,
        fontSize: fontSize.value,
        x: p.x,
        y: p.y,
        width: Math.min(width.value - p.x, text.value.length * fontSize.value),
        height: fontSize.value * 1.3,
      })
      return
    }
    if (tool.value === 'shape') {
      const layer = createLayer('shape', {
        shape: shapeMode.value,
        color: foreground.value,
        ...(selection.value || { x: p.x, y: p.y, width: 200, height: 120 }),
      })
      gesture = { type: 'shape', start: p, layer, moved: false }
      return
    }
    if (tool.value === 'gradient') {
      const layer = createLayer('gradient', { color: foreground.value, endColor: background.value })
      layer.mask = await localSelectionMask(layer)
      gesture = { type: 'gradient', start: p, layer }
      return
    }
    if (tool.value === 'brush' || tool.value === 'eraser') {
      let layer = activeLayer.value
      if (tool.value === 'eraser' && layer?.type === 'image') {
        layer.type = 'paint'
        layer.base = layer.src
        layer.strokes = []
      }
      if (layer?.type !== 'paint') layer = createLayer('paint', { strokes: [] })
      const clip = await localSelectionMask(layer)
      layer.strokes.push({
        points: [localPoint(layer, p)],
        color: foreground.value,
        size: brushSize.value,
        erase: tool.value === 'eraser',
        clip,
      })
      gesture = { type: 'paint', layer }
      draw()
      return
    }
    if (activeLayer.value)
      gesture = {
        type: 'move',
        start: p,
        origin: { x: activeLayer.value.x, y: activeLayer.value.y },
        layer: activeLayer.value,
        members: layers.value
          .filter((item) => item.groupId === activeId.value)
          .map((layer) => ({ layer, x: layer.x, y: layer.y })),
      }
  }

  function pointerMove(event) {
    if (!gesture) return
    if (gesture.type === 'pan') {
      pan.value = {
        x: gesture.origin.x + event.clientX - gesture.start.x,
        y: gesture.origin.y + event.clientY - gesture.start.y,
      }
      return
    }
    const p = point(event)
    if (gesture.type === 'selection')
      selection.value = {
        ...selection.value,
        x: Math.min(p.x, gesture.start.x),
        y: Math.min(p.y, gesture.start.y),
        width: Math.abs(p.x - gesture.start.x),
        height: Math.abs(p.y - gesture.start.y),
      }
    if (gesture.type === 'move') {
      const dx = p.x - gesture.start.x,
        dy = p.y - gesture.start.y
      gesture.layer.x = gesture.origin.x + dx
      gesture.layer.y = gesture.origin.y + dy
      if (gesture.layer.type === 'group') {
        for (const member of gesture.members || []) {
          member.layer.x = member.x + dx
          member.layer.y = member.y + dy
        }
      }
    }
    if (gesture.type === 'shape') {
      gesture.moved = true
      Object.assign(gesture.layer, {
        x: Math.min(p.x, gesture.start.x),
        y: Math.min(p.y, gesture.start.y),
        width: Math.max(1, Math.abs(p.x - gesture.start.x)),
        height: Math.max(1, Math.abs(p.y - gesture.start.y)),
      })
    }
    if (gesture.type === 'paint') gesture.layer.strokes.at(-1).points.push(localPoint(gesture.layer, p))
    if (gesture.type === 'retouch') retouch(p)
    if (gesture.type === 'quick') quickSelection(p)
    if (gesture.type === 'gradient') {
      gesture.layer.from = gesture.start
      gesture.layer.to = p
    }
    draw()
  }

  function pointerUp() {
    if (gesture?.type === 'retouch') {
      const key = gesture.layer.src
      gesture.layer.src = gesture.output.toDataURL('image/png')
      imageCache.delete(key)
      draw()
    }
    if (gesture?.type === 'quick') finishQuickSelection()
    if (gesture?.type === 'selection' && tool.value === 'wand' && brushMode.value === 'object')
      objectSelection({ ...selection.value })
    gesture = null
  }

  async function startQuickSelection(p, append) {
    const w = width.value,
      h = height.value
    gesture = {
      type: 'quick',
      pixels: canvas.value.getContext('2d').getImageData(0, 0, w, h).data,
      mask: append && selection.value ? await selectionPixels() : new Uint8ClampedArray(w * h * 4),
    }
    lastSelection.value = selection.value
    quickSelection(p)
  }

  function quickSelection(p) {
    const w = width.value,
      h = height.value,
      x = Math.floor(p.x),
      y = Math.floor(p.y),
      r = Math.max(2, Math.round(brushSize.value / 2)),
      left = Math.max(0, x - r),
      top = Math.max(0, y - r),
      right = Math.min(w - 1, x + r),
      bottom = Math.min(h - 1, y + r)
    if (x < 0 || y < 0 || x >= w || y >= h) return
    const rw = right - left + 1,
      rh = bottom - top + 1,
      visited = new Uint8Array(rw * rh),
      queue = [y * w + x],
      target = gesture.pixels.slice((y * w + x) * 4, (y * w + x) * 4 + 4)
    while (queue.length) {
      const i = queue.pop(),
        px = i % w,
        py = Math.floor(i / w)
      if (px < left || py < top || px > right || py > bottom || Math.hypot(px - x, py - y) > r) continue
      const local = (py - top) * rw + px - left
      if (visited[local]) continue
      visited[local] = 1
      const at = i * 4,
        data = gesture.pixels
      if (
        Math.abs(data[at] - target[0]) + Math.abs(data[at + 1] - target[1]) + Math.abs(data[at + 2] - target[2]) >
          tolerance.value * 3 ||
        Math.abs(data[at + 3] - target[3]) > tolerance.value
      )
        continue
      gesture.mask.set([255, 255, 255, 255], at)
      if (px > left) queue.push(i - 1)
      if (px < right) queue.push(i + 1)
      if (py > top) queue.push(i - w)
      if (py < bottom) queue.push(i + w)
    }
    selection.value = { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
  }

  function finishQuickSelection() {
    const output = document.createElement('canvas')
    output.width = width.value
    output.height = height.value
    output.getContext('2d').putImageData(new ImageData(gesture.mask, width.value, height.value), 0, 0)
    selection.value = { x: 0, y: 0, width: width.value, height: height.value, mask: output.toDataURL('image/png') }
  }

  function localPoint(layer, p) {
    const a = (-layer.rotation * Math.PI) / 180,
      dx = p.x - layer.x - layer.width / 2,
      dy = p.y - layer.y - layer.height / 2,
      x = dx * Math.cos(a) - dy * Math.sin(a) + layer.width / 2,
      y = dx * Math.sin(a) + dy * Math.cos(a) + layer.height / 2
    return { x: layer.flipX ? layer.width - x : x, y: layer.flipY ? layer.height - y : y }
  }

  async function startRetouch(p, event) {
    const layer = activeLayer.value
    if (!layer || layer.locked) return
    const point = localPoint(layer, p)
    if (brushMode.value === 'clone' && event.altKey) {
      cloneOrigin.value = point
      return
    }
    if (brushMode.value === 'clone' && !cloneOrigin.value) {
      error.value = '按住 Option / Alt 点击设置仿制来源'
      return
    }
    const pixels = await localPixels(layer),
      output = document.createElement('canvas')
    output.width = pixels.width
    output.height = pixels.height
    output.getContext('2d').putImageData(pixels, 0, 0)
    checkpoint()
    const key = `paint:${crypto.randomUUID()}`
    imageCache.set(key, Promise.resolve(output))
    Object.assign(layer, { type: 'image', src: key, base: null, strokes: [] })
    gesture = {
      type: 'retouch',
      layer,
      output,
      pixels,
      start: point,
      mask: selection.value ? await selectionPixels() : null,
    }
    retouch(p)
  }

  function retouch(p) {
    const { layer, output, pixels, start, mask } = gesture,
      point = localPoint(layer, p),
      w = output.width,
      h = output.height,
      r = Math.max(1, brushSize.value / 2),
      ctx = output.getContext('2d'),
      left = Math.max(0, Math.floor(point.x - r)),
      top = Math.max(0, Math.floor(point.y - r)),
      right = Math.min(w, Math.ceil(point.x + r)),
      bottom = Math.min(h, Math.ceil(point.y + r))
    if (right <= left || bottom <= top) return
    const patch = ctx.getImageData(left, top, right - left, bottom - top),
      mode =
        tool.value === 'dodge'
          ? brushMode.value === 'burn'
            ? 'burn'
            : 'dodge'
          : brushMode.value === 'clone'
            ? 'clone'
            : 'heal'
    let average = [0, 0, 0],
      count = 0
    if (mode === 'heal')
      for (let a = 0; a < 24; a++) {
        const theta = (a / 24) * Math.PI * 2,
          x = Math.max(0, Math.min(w - 1, Math.round(point.x + Math.cos(theta) * r * 1.2))),
          y = Math.max(0, Math.min(h - 1, Math.round(point.y + Math.sin(theta) * r * 1.2))),
          at = (y * w + x) * 4
        if (pixels.data[at + 3]) {
          for (let c = 0; c < 3; c++) average[c] += pixels.data[at + c]
          count++
        }
      }
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) {
        const distance = Math.hypot(x - point.x, y - point.y) / r
        if (distance > 1) continue
        let strength = (1 - distance) * 0.5
        if (mask) {
          const a = (layer.rotation * Math.PI) / 180,
            dx = x - w / 2,
            dy = y - h / 2,
            wx = Math.round(layer.x + w / 2 + dx * Math.cos(a) - dy * Math.sin(a)),
            wy = Math.round(layer.y + h / 2 + dx * Math.sin(a) + dy * Math.cos(a))
          strength *=
            wx < 0 || wy < 0 || wx >= width.value || wy >= height.value
              ? 0
              : mask[(wy * width.value + wx) * 4 + 3] / 255
        }
        const i = ((y - top) * patch.width + x - left) * 4,
          sx = Math.round(cloneOrigin.value?.x + x - start.x),
          sy = Math.round(cloneOrigin.value?.y + y - start.y),
          source = (sy * w + sx) * 4
        for (let c = 0; c < 3; c++) {
          const old = patch.data[i + c]
          let next =
            mode === 'dodge'
              ? old + (255 - old) * 0.35
              : mode === 'burn'
                ? old * 0.65
                : mode === 'heal'
                  ? count
                    ? average[c] / count
                    : old
                  : sx < 0 || sy < 0 || sx >= w || sy >= h
                    ? old
                    : pixels.data[source + c]
          patch.data[i + c] = old * (1 - strength) + next * strength
        }
        if (mode === 'clone' && sx >= 0 && sy >= 0 && sx < w && sy < h) patch.data[i + 3] = pixels.data[source + 3]
      }
    ctx.putImageData(patch, left, top)
    draw()
  }

  return { pointerDown, pointerMove, pointerUp }
}
