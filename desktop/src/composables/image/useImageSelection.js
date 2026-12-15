export function useImageSelection(
  { canvas, activeId, activeLayer, width, height, error, editing, selection, selectedLayerIds, lastSelection },
  { checkpoint, createLayer, draw },
  { props, localUrls, clipboard, image, localPixels, filterWorker },
) {
  function deselect() {
    if (selection.value) lastSelection.value = JSON.parse(JSON.stringify(selection.value))
    selection.value = null
  }

  async function selectionPixels() {
    const target = document.createElement('canvas')
    target.width = width.value
    target.height = height.value
    const ctx = target.getContext('2d'),
      s = selection.value
    ctx.fillStyle = '#fff'
    if (!s) ctx.fillRect(0, 0, target.width, target.height)
    else {
      const shape = document.createElement('canvas')
      shape.width = target.width
      shape.height = target.height
      const paint = shape.getContext('2d')
      paint.fillStyle = '#fff'
      if (s.mask) paint.drawImage(await image(s.mask), 0, 0)
      else if (s.kind === 'ellipse') {
        paint.beginPath()
        paint.ellipse(s.x + s.width / 2, s.y + s.height / 2, s.width / 2, s.height / 2, 0, 0, Math.PI * 2)
        paint.fill()
      } else if (s.points?.length) {
        paint.beginPath()
        s.points.forEach((p, i) => (i ? paint.lineTo(p.x, p.y) : paint.moveTo(p.x, p.y)))
        paint.closePath()
        paint.fill()
      } else paint.fillRect(s.x, s.y, s.width, s.height)
      if (s.inverted) {
        ctx.fillRect(0, 0, target.width, target.height)
        ctx.globalCompositeOperation = 'destination-out'
      }
      ctx.drawImage(shape, 0, 0)
    }
    return ctx.getImageData(0, 0, target.width, target.height).data
  }

  async function localSelectionMask(layer) {
    if (!selection.value) return null
    const mask = document.createElement('canvas')
    mask.width = width.value
    mask.height = height.value
    mask.getContext('2d').putImageData(new ImageData(await selectionPixels(), width.value, height.value), 0, 0)
    const target = document.createElement('canvas')
    target.width = layer.width
    target.height = layer.height
    const ctx = target.getContext('2d'),
      angle = (layer.rotation * Math.PI) / 180,
      sx = layer.flipX ? -1 : 1,
      sy = layer.flipY ? -1 : 1,
      a = sx * Math.cos(angle),
      b = -sy * Math.sin(angle),
      c = sx * Math.sin(angle),
      d = sy * Math.cos(angle),
      cx = layer.x + layer.width / 2,
      cy = layer.y + layer.height / 2
    ctx.setTransform(a, b, c, d, layer.width / 2 - a * cx - c * cy, layer.height / 2 - b * cx - d * cy)
    ctx.drawImage(mask, 0, 0)
    return target.toDataURL('image/png')
  }

  async function modifySelection(kind, radius) {
    if (!selection.value) return
    if (!Number.isFinite(radius) || radius < 1 || radius > 40) {
      error.value = '选区修改范围须在 1—40 像素之间'
      return
    }
    editing.value = true
    try {
      const original = await selectionPixels(),
        result = await filterWorker({ width: width.value, height: height.value, data: original }, 'gaussian', {
          radius,
        })
      if (kind !== 'feather')
        for (let i = 3; i < result.data.length; i += 4)
          result.data[i] = result.data[i] > (kind === 'expand' ? 12 : 242) ? 255 : 0
      const target = document.createElement('canvas')
      target.width = width.value
      target.height = height.value
      target.getContext('2d').putImageData(new ImageData(result.data, width.value, height.value), 0, 0)
      lastSelection.value = selection.value
      selection.value = {
        x: 0,
        y: 0,
        width: width.value,
        height: height.value,
        mask: target.toDataURL('image/png'),
      }
    } catch (reason) {
      error.value = reason.message
    } finally {
      editing.value = false
    }
  }

  async function copySelection(cut = false) {
    if (!selection.value || !activeLayer.value) return
    try {
      const layer = activeLayer.value,
        pixels = await localPixels(layer),
        mask = await selectionPixels(),
        copy = pixels.data.slice(),
        a = (layer.rotation * Math.PI) / 180,
        cos = Math.cos(a),
        sin = Math.sin(a)
      for (let y = 0; y < pixels.height; y++)
        for (let x = 0; x < pixels.width; x++) {
          const dx = (layer.flipX ? pixels.width - x - 1 : x) - pixels.width / 2,
            dy = (layer.flipY ? pixels.height - y - 1 : y) - pixels.height / 2,
            wx = Math.round(layer.x + pixels.width / 2 + dx * cos - dy * sin),
            wy = Math.round(layer.y + pixels.height / 2 + dx * sin + dy * cos),
            m =
              wx < 0 || wy < 0 || wx >= width.value || wy >= height.value
                ? 0
                : mask[(wy * width.value + wx) * 4 + 3] / 255,
            i = (y * pixels.width + x) * 4 + 3
          copy[i] *= m
          if (cut) pixels.data[i] *= 1 - m
        }
      const target = document.createElement('canvas')
      target.width = pixels.width
      target.height = pixels.height
      target.getContext('2d').putImageData(new ImageData(copy, pixels.width, pixels.height), 0, 0)
      clipboard.value = {
        ...JSON.parse(JSON.stringify(layer)),
        type: 'image',
        base: null,
        strokes: [],
        src: target.toDataURL('image/png'),
        maskRect: null,
      }
      if (cut && !layer.locked) {
        checkpoint()
        target.getContext('2d').putImageData(pixels, 0, 0)
        Object.assign(layer, { type: 'image', base: null, strokes: [], src: target.toDataURL('image/png') })
        draw()
      }
    } catch (reason) {
      error.value = reason.message
    }
  }

  function pasteSelection() {
    if (!clipboard.value) return
    checkpoint()
    createLayer('image', {
      ...JSON.parse(JSON.stringify(clipboard.value)),
      id: crypto.randomUUID(),
      name: '粘贴图层',
    })
    selectedLayerIds.value = [activeId.value]
    draw()
  }

  async function objectSelection(region) {
    if (!props.removeBackground || region.width < 2 || region.height < 2) return
    editing.value = true
    error.value = ''
    try {
      const x = Math.max(0, Math.floor(region.x)),
        y = Math.max(0, Math.floor(region.y)),
        w = Math.min(width.value - x, Math.round(region.width)),
        h = Math.min(height.value - y, Math.round(region.height))
      if (w < 2 || h < 2) return
      const crop = document.createElement('canvas')
      crop.width = w
      crop.height = h
      crop.getContext('2d').drawImage(canvas.value, x, y, w, h, 0, 0, w, h)
      const blob = await new Promise((resolve) => crop.toBlob(resolve, 'image/png')),
        result = await props.removeBackground(new File([blob], 'selection.png', { type: 'image/png' })),
        url = URL.createObjectURL(result)
      localUrls.push(url)
      const cutout = await image(url),
        mask = document.createElement('canvas')
      mask.width = width.value
      mask.height = height.value
      mask.getContext('2d').drawImage(cutout, x, y, w, h)
      lastSelection.value = selection.value
      selection.value = { x: 0, y: 0, width: width.value, height: height.value, mask: mask.toDataURL('image/png') }
    } catch (reason) {
      error.value = reason.message
    } finally {
      editing.value = false
    }
  }

  return {
    deselect,
    selectionPixels,
    localSelectionMask,
    modifySelection,
    copySelection,
    pasteSelection,
    objectSelection,
  }
}
