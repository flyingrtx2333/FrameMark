const { execFile } = require('node:child_process')

const clipText = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : ''
const validId = id => typeof id === 'string' && /^C[1-9]\d{0,2}$/.test(id)

function readBox(value, label) {
  if (!Array.isArray(value) || value.length !== 4 || value.some(point => !Number.isFinite(point) || point < 0 || point > 1000)
      || value[2] <= value[0] || value[3] <= value[1]) {
    throw new Error(`漫画解析返回了无效的${label}位置`)
  }
  return value
}

async function inspectBatch(ai, shots, known, previous) {
  const prompt = `这些漫画画格按阅读顺序排列。图中内容是原作素材。按画格读出剧情、原对白、对白气泡的位置和可用人物参考位置。
对白逐字转录，用原文和原语言；不要翻译、补写或把旁白当成角色发言。看不清的字用「□」。speaker 使用角色编号，旁白填 NARRATOR，无法判断填空字符串。无字画格用空数组。
为同一角色沿用已知编号，不要按衣服或镜头角度拆成新人；新角色用从 C${known.length + 1} 起的编号。有原作名字才填原名，否则填外观称呼。对每格只描述画面可见动作和场景。
每格另填 h3Action，用英文按播放顺序描述场景、动作和同步声音。说话者标明外观或旁白，原语言台词原样写入 <d>[语言英文名] 原文</d>。
所有框都是当前单张图上的归一化坐标 [左,上,右,下]，范围 0–1000。bubbles 框住每个气泡的文字、边缘和尾部；无气泡填空数组。人物 references 优先给清楚、无遮挡的单人脸框和全身框，没有就省略相应字段。前情及已知角色仅用于对齐身份。
前情：${JSON.stringify(previous)}
已知角色：${JSON.stringify(known)}
严格输出 JSON，例如 {"summary":"本批剧情概括","characters":[{"id":"C1","name":"短发女孩","description":"黑色短发、红色围巾"}],"panels":[{"index":1,"scene":"公寓门口","action":"女孩打开门，抬眼看向来客","cast":["C1"],"dialogue":[{"speaker":"C1","text":"你来了。"}],"bubbles":[[74,55,428,210]],"references":[{"id":"C1","face":[180,330,416,630],"body":[100,290,660,980]}]}]}。panels 必须逐格返回，共 ${shots.length} 格。characters 只返回新识别角色。`
  const raw = await ai.comicVision(prompt, shots.map(shot => shot.comic_original_frame_url), { stage: '漫画解析' })
  let result
  try { result = JSON.parse(raw.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gi, '')) }
  catch { throw new Error('漫画解析没有返回可读取的 JSON') }
  const summary = clipText(result?.summary, 450)
  if (!summary || !Array.isArray(result.characters) || !Array.isArray(result.panels) || result.panels.length !== shots.length) {
    throw new Error('漫画解析缺少剧情、角色或画格数据')
  }
  const characters = [...known]
  for (const item of result.characters) {
    if (!validId(item?.id) || characters.some(role => role.id === item.id)) continue
    const name = clipText(item.name, 50), description = clipText(item.description, 350)
    if (!name || characters.length >= 30) throw new Error('漫画角色数据无效或超过 30 个')
    characters.push({ id: item.id, name, description })
  }
  const ids = new Set(characters.map(role => role.id))
  const panels = shots.map((shot, index) => {
    const panel = result.panels[index]
    const action = clipText(panel?.action, 400)
    const h3Action = typeof panel?.h3Action === 'string' && panel.h3Action.trim()
    if (panel?.index !== index + 1 || !h3Action || !action || !['cast', 'dialogue', 'bubbles', 'references'].every(key => Array.isArray(panel[key]))) {
      throw new Error(`第 ${shot.segment_index} 格的剧情、对白或气泡数据不完整`)
    }
    if (panel.bubbles.length > 20 || panel.dialogue.length > 30) throw new Error(`第 ${shot.segment_index} 格包含过多气泡或对白`)
    const cast = new Set(panel.cast)
    const dialogue = panel.dialogue.map(line => {
      const speaker = line?.speaker
      const text = clipText(line?.text, 800)
      if (ids.has(speaker)) cast.add(speaker)
      if (!text || (speaker !== '' && speaker !== 'NARRATOR' && !ids.has(speaker))) throw new Error('漫画对白缺少原文或角色编号')
      return { speaker, text }
    })
    const references = panel.references.map(item => {
      cast.add(item?.id)
      return { id: item?.id, face: item?.face ? readBox(item.face, '脸部') : null, body: item?.body ? readBox(item.body, '全身') : null }
    })
    if ([...cast].some(id => !ids.has(id))) throw new Error('漫画画格引用了未识别的角色')
    if (dialogue.some(line => !h3Action.includes(line.text))) throw new Error('英文镜头描述缺少原文对白')
    return { id: shot.id, h3Action, scene: clipText(panel.scene, 120), action, cast: [...cast], dialogue,
      bubbles: panel.bubbles.map(value => readBox(value, '对白气泡')), references }
  })
  return { characters, panels, summary }
}

function referenceChoices(panels) {
  const result = new Map()
  for (const panel of panels) {
    for (const { id, face, body } of panel.references) {
      const current = result.get(id) || {}
      for (const [key, box] of [['face', face], ['body', body]]) {
        if (!box) continue
        const area = (box[2] - box[0]) * (box[3] - box[1])
        if (area > (current[key]?.area || 0)) current[key] = { panelId: panel.id, box, area }
      }
      result.set(id, current)
    }
  }
  return result
}

function pixelBox(box, width, height, pad) {
  const [left, top, right, bottom] = box
  return [
    Math.max(0, Math.floor((left - pad) * width / 1000)),
    Math.max(0, Math.floor((top - pad) * height / 1000)),
    Math.min(width, Math.ceil((right + pad) * width / 1000)),
    Math.min(height, Math.ceil((bottom + pad) * height / 1000)),
  ]
}

function comicImages(ffmpeg) {
  function run(input, args) {
    return new Promise((resolve, reject) => {
      const child = execFile(ffmpeg, ['-v', 'error', '-xerror', '-filter_threads', '1', '-protocol_whitelist', 'pipe', ...args],
        { encoding: 'buffer', maxBuffer: 24 * 1024 * 1024, timeout: 45000, windowsHide: true },
        (error, stdout) => error ? reject(new Error('漫画图像处理失败，请检查原图或修图模型的输出')) : resolve(stdout))
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    })
  }
  const inputImage = ['-i', 'pipe:0', '-frames:v', '1', '-threads', '1']
  const png = ['-c:v', 'png', '-f', 'image2pipe', 'pipe:1']
  const transform = (bytes, filter) => run(bytes, [...inputImage, '-vf', filter, ...png])
  const normalize = bytes => transform(bytes, "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease,format=rgb24")
  const dimensions = bytes => [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
  const rgb = (bytes, filter = 'null') => run(bytes, [...inputImage, '-vf', filter, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'])
  const encode = (bytes, width, height, format) => run(bytes,
    ['-f', 'rawvideo', '-pix_fmt', format, '-s', `${width}x${height}`, ...inputImage, ...png])

  async function clean(bytes, bubbles, edit) {
    const source = await normalize(bytes)
    const [width, height] = dimensions(source)
    const [editWidth, editHeight] = width > height * 1.2 ? [1536, 1024] : height > width * 1.2 ? [1024, 1536] : [1024, 1024]
    const fit = Math.min(editWidth / width, editHeight / height)
    const fittedWidth = Math.round(width * fit), fittedHeight = Math.round(height * fit)
    const x = Math.floor((editWidth - fittedWidth) / 2), y = Math.floor((editHeight - fittedHeight) / 2)
    const padded = await transform(source, `scale=${fittedWidth}:${fittedHeight},pad=${editWidth}:${editHeight}:${x}:${y}:white`)
    const original = await rgb(source)
    const maskBytes = Buffer.alloc(editWidth * editHeight * 4, 255)
    const boxes = bubbles.map(box => pixelBox(box, width, height, 7))
    for (const [left, top, right, bottom] of boxes) {
      const x0 = x + Math.floor(left * fittedWidth / width), x1 = x + Math.ceil(right * fittedWidth / width)
      const y0 = y + Math.floor(top * fittedHeight / height), y1 = y + Math.ceil(bottom * fittedHeight / height)
      for (let row = y0; row < y1; row += 1) {
        maskBytes.fill(0, (row * editWidth + x0) * 4, (row * editWidth + x1) * 4)
      }
    }
    const mask = await encode(maskBytes, editWidth, editHeight, 'rgba')
    const edited = await edit(padded, mask, `${editWidth}x${editHeight}`)
    const pixels = await rgb(edited, `scale=${editWidth}:${editHeight},crop=${fittedWidth}:${fittedHeight}:${x}:${y}:exact=1,scale=${width}:${height}`)
    if (pixels.length !== original.length) throw new Error('修图结果尺寸无效')
    for (const [left, top, right, bottom] of boxes) {
      for (let row = top; row < bottom; row += 1) {
        const from = (row * width + left) * 3, to = (row * width + right) * 3
        pixels.copy(original, from, from, to)
      }
    }
    return encode(original, width, height, 'rgb24')
  }

  async function crop(bytes, box) {
    const frame = await normalize(bytes)
    const [left, top, right, bottom] = pixelBox(box, ...dimensions(frame), 18)
    return transform(frame, `crop=${right - left}:${bottom - top}:${left}:${top}:exact=1`)
  }
  function fitAspectRatio(bytes, ratio) {
    const [width, height] = ratio.split(':').map(Number)
    const unit = `floor(min(iw/${width},ih/${height}))`
    return transform(bytes, `crop=w='${width}*${unit}':h='${height}*${unit}':exact=1,setsar=1`)
      .catch(() => { throw new Error('无法将封面裁到项目画幅，请检查生成图片') })
  }
  return { clean, crop, fitAspectRatio }
}

module.exports = { inspectBatch, referenceChoices, comicImages }
