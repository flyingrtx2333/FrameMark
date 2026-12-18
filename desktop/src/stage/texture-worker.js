// The full decode stays off the GPU. Transfer just the requested mip tiles
// to the renderer. A two-pixel gutter makes linear filtering cross tile edges.
const images = new Map()
const tile = 256,
  border = 2,
  edge = tile + 2 * border
const canvas = new OffscreenCanvas(edge, edge)
const context = canvas.getContext('2d', { willReadFrequently: true })

function level(record, mip) {
  if (!record.levels[mip]) {
    const image = level(record, mip - 1)
    const next = new OffscreenCanvas(image.width / 2, image.height / 2)
    next.getContext('2d').drawImage(image, 0, 0, next.width, next.height)
    record.levels[mip] = next
  }
  return record.levels[mip]
}

// A request crossing an image boundary needs a strip from the opposite
// edge (repeat), the nearest texel (clamp), or the reflected edge (mirror).
function spans(first, size, wrap) {
  const parts = []
  const lo = Math.max(0, first),
    hi = Math.min(size, first + edge)
  parts.push([lo, hi - lo, lo - first, hi - lo, false])
  if (first < 0) parts.push([wrap === 1 ? size + first : 0, wrap ? -first : 1, 0, -first, wrap === 2])
  const extra = first + edge - size
  if (extra > 0)
    parts.push([wrap === 1 ? 0 : size - (wrap ? extra : 1), wrap ? extra : 1, edge - extra, extra, wrap === 2])
  return parts
}

self.onmessage = ({ data }) => {
  const { id, image, x, y, mip, key } = data
  if (image) {
    images.set(id, { ...data, levels: [image] })
    return
  }
  const source = images.get(id)
  if (!source) return
  if (data.drop) {
    source.image.close()
    for (let i = 1; i < source.levels.length; i++) {
      const mipCanvas = source.levels[i]
      if (mipCanvas) {
        mipCanvas.width = 0
        mipCanvas.height = 0
      }
    }
    source.levels.length = 0
    images.delete(id)
    return
  }
  const bitmap = level(source, mip)
  const left = x * tile - border
  const top = (source.flip ? bitmap.height - (y + 1) * tile : y * tile) - border
  context.setTransform(1, 0, 0, 1, 0, 0)
  context.clearRect(0, 0, edge, edge)
  for (const [sx, sw, dx, dw, rx] of spans(left, bitmap.width, source.wrap[0])) {
    for (const [sy, sh, dy, dh, ry] of spans(top, bitmap.height, source.wrap[1])) {
      const reverse = ry !== source.flip
      const start = source.flip ? edge - dy - dh : dy
      context.setTransform(rx ? -1 : 1, 0, 0, reverse ? -1 : 1, rx ? dx + dw : dx, reverse ? start + dh : start)
      context.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh)
    }
  }
  const bytes = context.getImageData(0, 0, edge, edge).data
  self.postMessage({ key, bytes, serial: data.serial }, [bytes.buffer])
}
