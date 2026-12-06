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

async function prepareCharacterSheet(ffmpeg, image) {
  if (!ffmpeg) throw new Error('本机媒体引擎不可用，无法处理角色三视图')
  const ppm = await runImage(ffmpeg, image, ['-vf', "scale=w='min(1536,iw)':h=-2,format=rgb24", '-c:v', 'ppm'])
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\n/.exec(ppm.toString('ascii', 0, 64))
  const width = Number(header?.[1]), height = Number(header?.[2])
  const pixels = ppm.subarray(header?.[0].length)
  const invalid = () => new Error('三视图需要纯白背景和互相分开的正、侧、背三个全身视图，请重新生成')
  if (!header || width < 192 || height < 128 || width / height < 1.25 || pixels.length !== width * height * 3) throw invalid()

  const blank = new Uint8Array(width * height)
  const queue = new Uint32Array(blank.length)
  let last = 0
  function addBackground(index) {
    if (blank[index]) return
    const at = index * 3
    const minimum = Math.min(pixels[at], pixels[at + 1], pixels[at + 2])
    const maximum = Math.max(pixels[at], pixels[at + 1], pixels[at + 2])
    if (minimum < 204 || maximum - minimum > 28) return
    blank[index] = 1
    queue[last++] = index
  }
  for (let x = 0; x < width; x++) {
    addBackground(x)
    addBackground((height - 1) * width + x)
  }
  for (let y = 0; y < height; y++) {
    addBackground(y * width)
    addBackground(y * width + width - 1)
  }
  for (let first = 0; first < last; first++) {
    const index = queue[first], x = index % width
    if (x) addBackground(index - 1)
    if (x < width - 1) addBackground(index + 1)
    if (index >= width) addBackground(index - width)
    if (index + width < blank.length) addBackground(index + width)
  }

  const columnCounts = new Uint32Array(width)
  for (let i = 0; i < blank.length; i++) {
    if (blank[i]) pixels.fill(255, i * 3, i * 3 + 3)
    else columnCounts[i % width] += 1
  }
  const edgeLimit = Math.max(4, Math.floor(height * 0.05))
  if (last < blank.length * 0.24 || columnCounts[0] > edgeLimit || columnCounts[width - 1] > edgeLimit) throw invalid()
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
  const { left, right, top, bottom } = views[0]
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
  const [sheet, identity] = await Promise.all([png(pixels, width, height), png(portrait, portraitWidth, portraitHeight)])
  return { sheet, identity }
}

module.exports = { prepareCharacterSheet }
