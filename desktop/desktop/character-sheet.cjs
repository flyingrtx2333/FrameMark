const { execFile } = require('node:child_process')

function runImage(ffmpeg, input, args) {
  return new Promise((resolve, reject) => {
    const child = execFile(ffmpeg, ['-v', 'error', '-xerror', '-filter_threads', '1', '-protocol_whitelist', 'pipe',
      '-i', 'pipe:0', '-frames:v', '1', '-threads', '1', ...args, '-f', 'image2pipe', 'pipe:1'],
    { encoding: 'buffer', maxBuffer: 12 * 1024 * 1024, timeout: 45000, windowsHide: true },
    (error, output) => error ? reject(new Error('角色设定图读取失败，请重试')) : resolve(output))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

async function prepareCharacterSheet(ffmpeg, image, { identityCard = false } = {}) {
  if (!ffmpeg) throw new Error('本机媒体引擎不可用，无法处理角色三视图')
  const ppm = await runImage(ffmpeg, image, ['-vf', "scale=w='min(1536,iw)':h=-2,format=rgb24", '-c:v', 'ppm'])
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\n/.exec(ppm.toString('ascii', 0, 64))
  const width = Number(header?.[1]), height = Number(header?.[2])
  const pixels = ppm.subarray(header?.[0].length)
  const invalid = () => new Error('三视图需要纯白背景和互相分开的正、侧、背三个全身视图，请重新生成')
  if (!header || width < 192 || height < 128 || width / height < 1.25 || pixels.length !== width * height * 3) throw invalid()

  const size = width * height
  const edges = []
  for (let x = 0; x < width; x++) edges.push(x, (height - 1) * width + x)
  for (let y = 1; y < height - 1; y++) edges.push(y * width, y * width + width - 1)

  function isLightNeutral(index) {
    const at = index * 3
    const red = pixels[at], green = pixels[at + 1], blue = pixels[at + 2]
    const minimum = Math.min(red, green, blue)
    return minimum >= 204 && Math.max(red, green, blue) - minimum <= 28
  }

  function connectedToEdges(matches) {
    const mask = new Uint8Array(size)
    const queue = new Uint32Array(size)
    let count = 0
    function add(index) {
      if (mask[index] || !matches(index)) return
      mask[index] = 1
      queue[count++] = index
    }
    for (const index of edges) add(index)
    for (let first = 0; first < count; first++) {
      const index = queue[first], x = index % width
      if (x) add(index - 1)
      if (x < width - 1) add(index + 1)
      if (index >= width) add(index - width)
      if (index + width < size) add(index + width)
    }
    return { mask, count }
  }

  // The broad mask locates the three views. It may include highlights on pale clothing.
  const { mask: blank, count: backgroundArea } = connectedToEdges(isLightNeutral)
  const columnCounts = new Uint32Array(width)
  for (let i = 0; i < size; i++) {
    if (!blank[i]) columnCounts[i % width] += 1
  }
  const edgeLimit = Math.max(4, Math.floor(height * 0.05))
  if (backgroundArea < size * 0.24 || columnCounts[0] > edgeLimit || columnCounts[width - 1] > edgeLimit) throw invalid()
  function gutter(expected, minX, maxX) {
    const radius = width * 0.14
    const start = Math.max(Math.ceil(expected - radius), minX, 1)
    const end = Math.min(Math.floor(expected + radius), maxX, width - 2)
    let bestZero = -1, zeroDist = Infinity
    let bestLow = -1, lowScore = Infinity
    const maxShadowPixels = Math.max(4, Math.floor(height * 0.05))
    for (let x = start; x <= end; x++) {
      const distance = Math.abs(x - expected)
      if (!columnCounts[x] && !columnCounts[x - 1] && !columnCounts[x + 1]) {
        if (distance < zeroDist) {
          bestZero = x
          zeroDist = distance
        }
        continue
      }
      if (columnCounts[x] <= maxShadowPixels) {
        const score = columnCounts[x] * 4 + columnCounts[x - 1] + columnCounts[x + 1]
        if (score < lowScore || (score === lowScore && distance < Math.abs(bestLow - expected))) {
          bestLow = x
          lowScore = score
        }
      }
    }
    const best = bestZero >= 0 ? bestZero : bestLow
    if (best < 0) throw invalid()
    return best
  }
  const firstSplit = gutter(width / 3, Math.ceil(width * 0.14), Math.floor(width * 0.56))
  const secondSplit = gutter(width * 2 / 3, Math.max(Math.ceil(width * 0.44), firstSplit + Math.ceil(width * 0.12)), Math.floor(width * 0.86))
  const boundaries = [0, firstSplit, secondSplit, width]
  const views = boundaries.slice(0, -1).map((left, column) => {
    const right = boundaries[column + 1]
    const box = { left: right, right: left, top: height, bottom: 0 }
    for (let y = 0; y < height; y++) {
      for (let x = left; x < right; x++) {
        if (blank[y * width + x]) continue
        box.left = Math.min(box.left, x)
        box.right = Math.max(box.right, x)
        box.top = Math.min(box.top, y)
        box.bottom = Math.max(box.bottom, y)
      }
    }
    if (box.bottom - box.top < height * 0.36 || box.right - box.left < width * 0.025) throw invalid()
    return box
  })
  // Restrict whitening to colours sampled from the backdrop, with no path through other highlights.
  const backdropEdges = edges.filter(isLightNeutral)
  if (backdropEdges.length) {
    const backdrop = [0, 1, 2].map(channel => {
      const samples = backdropEdges.map(index => pixels[index * 3 + channel]).sort((a, b) => a - b)
      return samples[Math.floor(samples.length / 2)]
    })
    const { mask: backdropMask } = connectedToEdges(index => {
      const at = index * 3
      return backdrop.every((colour, channel) => Math.abs(pixels[at + channel] - colour) <= 5)
    })
    for (let i = 0; i < size; i++) {
      if (backdropMask[i]) pixels.fill(255, i * 3, i * 3 + 3)
    }
  }
  // Keep some of the original contour around the front view when cropping its reference.
  const front = views[0]
  const margin = Math.max(4, Math.ceil((front.bottom - front.top + 1) * .035))
  const left = Math.max(0, front.left - margin)
  const right = Math.min(firstSplit - 1, front.right + margin)
  const top = Math.max(0, front.top - margin)
  const bottom = Math.min(height - 1, front.bottom + margin)
  const personWidth = right - left + 1, personHeight = bottom - top + 1
  const portraitHeight = Math.ceil(Math.max(personHeight * 1.14, personWidth * 1.75))
  const portraitWidth = Math.ceil(portraitHeight * 2 / 3)
  const offsetX = Math.floor((portraitWidth - personWidth) / 2)
  const offsetY = Math.floor((portraitHeight - personHeight) / 2)
  const portrait = Buffer.alloc(portraitWidth * portraitHeight * 3, 255)
  for (let y = top; y <= bottom; y++) {
    const start = (y * width + left) * 3
    pixels.copy(portrait, ((y - top + offsetY) * portraitWidth + offsetX) * 3, start, start + personWidth * 3)
  }
  const png = (bytes, w, h) => runImage(ffmpeg, Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), bytes]), ['-c:v', 'png'])
  if (identityCard) {
    const side = Math.min(portraitWidth, Math.ceil(personHeight * 0.41))
    const x = Math.max(0,Math.floor((portraitWidth-side)/2))
    const y = Math.max(0,Math.min(portraitHeight-side,offsetY))
    const source = Buffer.concat([Buffer.from(`P6\n${portraitWidth} ${portraitHeight}\n255\n`),portrait])
    const layout = `[0:v]split[body][head];[body]scale=-2:512[figure];[head]crop=${side}:${side}:${x}:${y},scale=512:512[face];[figure][face]hstack`
    return {card:await runImage(ffmpeg,source,['-filter_complex_threads','1','-filter_complex',layout,'-c:v','png'])}
  }
  const [sheet, identity] = await Promise.all([png(pixels, width, height), png(portrait, portraitWidth, portraitHeight)])
  return { sheet, identity }
}

module.exports = { prepareCharacterSheet }
