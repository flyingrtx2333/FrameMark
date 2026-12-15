export function useImageRegions(
  { canvas, activeLayer, width, height, error, selection, lastSelection },
  { checkpoint, createLayer },
  { foreground, tolerance },
  { selectionPixels },
) {
  async function removeConnectedBackground(p) {
    try {
      const w = width.value,
        h = height.value,
        data = canvas.value.getContext('2d').getImageData(0, 0, w, h).data,
        x = Math.max(0, Math.min(w - 1, Math.floor(p.x))),
        y = Math.max(0, Math.min(h - 1, Math.floor(p.y))),
        start = y * w + x,
        target = data.slice(start * 4, start * 4 + 4),
        visited = new Uint8Array(w * h),
        queue = new Uint32Array(w * h),
        mask = new Uint8ClampedArray(w * h * 4)
      let head = 0,
        tail = 1
      queue[0] = start
      visited[start] = 1
      while (head < tail) {
        const i = queue[head++],
          at = i * 4
        if (
          Math.abs(data[at + 3] - target[3]) > tolerance.value ||
          Math.abs(data[at] - target[0]) +
            Math.abs(data[at + 1] - target[1]) +
            Math.abs(data[at + 2] - target[2]) >
            tolerance.value * 3
        )
          continue
        mask.set([255, 255, 255, 255], at)
        const px = i % w,
          py = Math.floor(i / w)
        for (const next of [i - 1, i + 1, i - w, i + w]) {
          const nx = next % w,
            ny = Math.floor(next / w)
          if (
            nx < 0 ||
            nx >= w ||
            ny < 0 ||
            ny >= h ||
            Math.abs(nx - px) + Math.abs(ny - py) !== 1 ||
            visited[next]
          )
            continue
          visited[next] = 1
          queue[tail++] = next
        }
      }
      const output = document.createElement('canvas')
      output.width = w
      output.height = h
      output.getContext('2d').putImageData(new ImageData(mask, w, h), 0, 0)
      lastSelection.value = selection.value
      selection.value = { x: 0, y: 0, width: w, height: h, mask: output.toDataURL('image/png') }
    } catch (reason) {
      error.value = reason.message
    }
  }

  async function fillConnectedRegion(p) {
    if (activeLayer.value?.locked) {
      error.value = '当前图层已锁定'
      return
    }
    try {
      const w = width.value,
        h = height.value,
        x = Math.floor(p.x),
        y = Math.floor(p.y),
        mask = selection.value ? await selectionPixels() : null
      const inside = (px, py) =>
        px >= 0 && py >= 0 && px < w && py < h && (!mask || mask[(py * w + px) * 4 + 3] > 0)
      if (!inside(x, y)) return
      const source = canvas.value.getContext('2d').getImageData(0, 0, w, h).data,
        start = y * w + x,
        at = start * 4,
        target = source.slice(at, at + 4)
      const rgb = foreground.value.match(/[a-f\d]{2}/gi).map((value) => parseInt(value, 16))
      const output = document.createElement('canvas')
      output.width = w
      output.height = h
      const ctx = output.getContext('2d'),
        pixels = ctx.createImageData(w, h),
        visited = new Uint8Array(w * h),
        queue = new Uint32Array(w * h)
      let head = 0,
        tail = 1
      queue[0] = start
      visited[start] = 1
      while (head < tail) {
        const index = queue[head++],
          offset = index * 4,
          px = index % w,
          py = Math.floor(index / w)
        if (
          Math.abs(source[offset + 3] - target[3]) > 24 ||
          (target[3] &&
            Math.abs(source[offset] - target[0]) +
              Math.abs(source[offset + 1] - target[1]) +
              Math.abs(source[offset + 2] - target[2]) >
              65)
        )
          continue
        pixels.data.set([...rgb, mask ? mask[offset + 3] : 255], offset)
        for (const next of [index - 1, index + 1, index - w, index + w]) {
          const nx = next % w,
            ny = Math.floor(next / w)
          if (Math.abs(nx - px) + Math.abs(ny - py) !== 1 || !inside(nx, ny) || visited[next]) continue
          visited[next] = 1
          queue[tail++] = next
        }
      }
      ctx.putImageData(pixels, 0, 0)
      checkpoint()
      createLayer('paint', { name: '填充', base: output.toDataURL('image/png'), strokes: [] })
    } catch (reason) {
      error.value = reason.message
    }
  }

  return { removeConnectedBackground, fillConnectedRegion }
}
