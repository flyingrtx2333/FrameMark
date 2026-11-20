// A gutter must run through the current rectangle. Decorative or borderless layouts can be imported one image per shot.
export function findComicPanels({ data, width, height }, rightToLeft = false) {
  const tone = new Uint8Array(width * height)
  for (let index = 0; index < tone.length; index += 1) {
    const channel = index * 4
    const red = data[channel], green = data[channel + 1], blue = data[channel + 2]
    tone[index] = Math.min(red, green, blue) >= 243 ? 1 : Math.max(red, green, blue) <= 18 ? 2 : 0
  }
  function ranges(start, end, crossStart, crossEnd, vertical, minimum) {
    const solid = position => {
      let white = 0, black = 0
      for (let across = crossStart; across < crossEnd; across += 1) {
        const pixel = tone[vertical ? across * width + position : position * width + across]
        white += pixel === 1
        black += pixel === 2
      }
      return Math.max(white, black) >= (crossEnd - crossStart) * 0.99
    }
    const lines = Array.from({ length: end - start }, (_, offset) => solid(start + offset))
    let first = start, last = end
    while (first < last && lines[first - start]) first += 1
    while (last > first && lines[last - start - 1]) last -= 1
    if (last - first < minimum) return [[start, end]]
    const groups = []
    let next = first
    for (let index = first; index < last;) {
      if (!lines[index - start]) { index += 1; continue }
      let gutterEnd = index + 1
      while (gutterEnd < last && lines[gutterEnd - start]) gutterEnd += 1
      if (gutterEnd - index >= 3 && index - next >= minimum && last - gutterEnd >= minimum) {
        groups.push([next, index])
        next = gutterEnd
      }
      index = gutterEnd
    }
    return [...groups, [next, last]]
  }
  function split(left, top, right, bottom) {
    const rows = ranges(top, bottom, left, right, false, Math.max(24, Math.round(height * 0.045)))
    if (rows.length > 1) return rows.flatMap(([start, end]) => split(left, start, right, end))
    const [y, yEnd] = rows[0]
    const cols = ranges(left, right, y, yEnd, true, Math.max(24, Math.round(width * 0.14)))
    if (cols.length > 1) {
      if (rightToLeft) cols.reverse()
      return cols.flatMap(([start, end]) => split(start, y, end, yEnd))
    }
    const [x, xEnd] = cols[0]
    return [{ x, y, width: xEnd - x, height: yEnd - y }]
  }
  return split(0, 0, width, height)
}

export async function comicPageToShots(file, { split, rightToLeft }) {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error(`无法读取图片「${file.name}」`) })
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
    const analysisWidth = 360
    const analysisHeight = Math.max(120, Math.min(1000, Math.round(bitmap.height / bitmap.width * analysisWidth)))
    let panels = [{ x: 0, y: 0, width: analysisWidth, height: analysisHeight }]
    if (split) {
      canvas.width = analysisWidth
      canvas.height = analysisHeight
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const detected = findComicPanels(context.getImageData(0, 0, canvas.width, canvas.height), rightToLeft)
      if (detected.length > 1) panels = detected
    }
    const shots = []
    for (const [index, rect] of panels.entries()) {
      const x = bitmap.width * rect.x / analysisWidth, y = bitmap.height * rect.y / analysisHeight
      const width = bitmap.width * rect.width / analysisWidth, height = bitmap.height * rect.height / analysisHeight
      const scale = Math.min(1, 1280 / Math.max(width, height))
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(bitmap, x, y, width, height, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.93))
      if (!blob) throw new Error(`无法导出「${file.name}」的画格`)
      shots.push(new File([blob], `画格 ${index + 1}.jpg`, { type: 'image/jpeg' }))
    }
    return shots
  } finally {
    bitmap.close()
  }
}
