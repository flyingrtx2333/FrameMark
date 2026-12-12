// The native service bounds a single camera request to 1280 per axis and
// 2M paths. Send contiguous sub-frusta through one resident scene. Only
// complete sample batches enter denoising, variance, bloom or display.
export function bandLayout({ width, height }, aspect) {
  const vertical = aspect < 1
  const ratio = vertical ? 1 / aspect : aspect
  const available = vertical ? Math.min(height, width * ratio) : Math.min(width, height * ratio)
  const length = Math.min(
    Math.round(available),
    1920,
    Math.floor(1280 * ratio),
    Math.floor(Math.sqrt(1920 * 1080 * ratio)),
  )
  if (!(length > 1280)) return null
  const short = Math.max(1, Math.round(length / ratio))
  return { width: vertical ? short : length, height: vertical ? length : short, vertical, length }
}

export function rayBands(canvas) {
  let layout,
    pixels,
    factors,
    start,
    parts,
    screenWidth,
    screenHeight,
    index = 0

  function release() {
    pixels = factors = undefined
  }
  function reset() {
    release()
    layout = undefined
    index = 0
  }
  function request({ quality, camera, continuous }, normal) {
    if (!canvas || continuous || quality !== 'high') return normal
    if (layout === undefined) {
      screenWidth = canvas.width
      screenHeight = canvas.height
      layout = bandLayout(canvas, camera.aspect)
    }
    if (!layout) return normal
    const { width, height, vertical, length } = layout
    // Show full spatial coverage as soon as possible, then recover an
    // even sample count. Use the same ray budget for every request.
    const spp = normal.offset === 0 ? 1 : normal.offset === 1 ? 3 : 2
    const span = Math.min(1280, Math.floor(2000000 / (spp * Math.min(width, height))))
    parts = Math.ceil(length / span)
    start = Math.floor((length * index) / parts)
    const size = Math.floor((length * (index + 1)) / parts) - start
    // Different subsequences avoid repeating the same pixel jitter.
    return {
      w: vertical ? width : size,
      h: vertical ? size : height,
      spp,
      offset: normal.offset + index * 32,
      band: size,
    }
  }

  function aim(header, size) {
    const { length, vertical } = layout
    const axis = vertical ? 16 : 12
    const scale = size / length,
      shift = (2 * start + size) / length - 1
    let radius = 0,
      focal = 0
    for (let i = 0; i < 3; i++) {
      const v = header[axis + i]
      radius += v * v
      focal += header[20 + i] ** 2
      header[20 + i] += shift * v
      header[axis + i] *= scale
    }
    // The aperture basis stays unit-length in the kernel. Keep the mip
    // footprint equal to one pixel of the original vertical field of view.
    if (vertical) header[23] *= scale
    // Project the off-axis forward depth back onto the full camera axis.
    // Older packets use unnormalised forward depth and no mip footprint.
    const tangent = radius / focal
    const projection = header[23] ? Math.sqrt(1 + tangent * shift * shift) : 1
    factors = new Float32Array(size)
    for (let i = 0; i < size; i++) {
      const u = (2 * (start + i + 0.5)) / length - 1
      factors[i] = projection / (1 + tangent * shift * u)
    }
  }

  function receive(data, w, h, count) {
    if (!layout) return { data, w, h }
    const { width, height, vertical } = layout
    pixels ??= new Float32Array(width * height * 4)
    for (let y = 0; y < h; y++) {
      const source = y * w * 4
      const dest = (vertical ? (start + y) * width : y * width + start) * 4
      pixels.set(data.subarray(source, source + w * 4), dest)
      for (let x = 0; x < w; x++) pixels[dest + x * 4 + 3] *= factors[vertical ? y : x]
    }
    if (++index < parts) return null
    index = 0
    const batch = { data: pixels, w: width, h: height }
    // DataTexture takes ownership of the first batch. Subsequent batches
    // are merged synchronously and can share one staging buffer.
    if (!count) pixels = undefined
    return batch
  }
  return {
    request,
    aim,
    receive,
    reset,
    release,
    resized: () => layout !== undefined && (screenWidth !== canvas.width || screenHeight !== canvas.height),
    get partial() {
      return index !== 0
    },
  }
}
