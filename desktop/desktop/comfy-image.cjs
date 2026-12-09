const { execFile, spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const net = require('node:net')
const { promisify } = require('node:util')
const { sshArgs } = require('./local-h3.cjs')
const { validUpscaleHost } = require('./video-upscale.cjs')

const exec = promisify(execFile)
const DEFAULT_IMAGE_HOST = 'encode-host'
const DEFAULT_IMAGE_PORT = 8194
const DEFAULT_COMFY_MODEL = 'juggernautXL_juggXIByRundiffusion.safetensors'
const DEFAULT_NEGATIVE_PROMPT = 'blurry, low quality, worst quality, deformed, bad anatomy, extra limbs, watermark, text, signature, jpeg artifacts'

const tunnels = new Map()
let queue = Promise.resolve()

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function pingComfy(localPort) {
  const response = await fetch(`http://127.0.0.1:${localPort}/system_stats`, { signal: AbortSignal.timeout(3000) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
}

async function startRemoteComfy(host, port) {
  const script = port === 8194
    ? "& 'D:/ComfyUI-H3-Encode/start-h3.ps1'"
    : `$existing = Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue; if (-not $existing) { throw 'ComfyUI 未在端口 ${Number(port)} 运行' }`
  try {
    await exec('ssh', [...sshArgs(host), '-T', '--', host, 'powershell', '-NoProfile', '-NonInteractive',
      '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeout: 20000, windowsHide: true })
  } catch (error) {
    const detail = error.stderr?.trim().split(/\r?\n/).at(-1)
    throw new Error(detail ? `${host} 无法启动 ComfyUI（${detail}）` : `${host} 无法连接或启动 ComfyUI`)
  }
}

async function ensureTunnel(host, remotePort) {
  const key = `${host}:${remotePort}`
  const existing = tunnels.get(key)
  if (existing) {
    try {
      await pingComfy(existing.localPort)
      return existing.localPort
    } catch {
      existing.close()
      tunnels.delete(key)
    }
  }

  await startRemoteComfy(host, remotePort)
  const localPort = await freePort()
  const child = spawn('ssh', [
    ...sshArgs(host), '-T', '-n', '-N', '-o', 'ExitOnForwardFailure=yes',
    '-L', `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`, host,
  ], { windowsHide: true })

  const entry = {
    localPort,
    close: () => { try { child.kill() } catch {} },
  }
  child.once('exit', () => {
    if (tunnels.get(key) === entry) tunnels.delete(key)
  })
  tunnels.set(key, entry)

  const deadline = Date.now() + 25000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break
    try {
      await pingComfy(localPort)
      return localPort
    } catch {
      await new Promise(resolve => setTimeout(resolve, 400))
    }
  }
  entry.close()
  tunnels.delete(key)
  throw new Error(`无法通过 SSH 隧道连接 ${host}:${remotePort} 上的 ComfyUI`)
}

function resolveDimensions(size = '1024x1024') {
  const match = String(size || '').match(/^(\d+)x(\d+)$/i)
  if (!match) return { width: 1024, height: 1024 }
  const w = Number(match[1])
  const h = Number(match[2])
  if (w > h) return { width: 1216, height: 832 }
  if (h > w) return { width: 832, height: 1216 }
  return { width: 1024, height: 1024 }
}

async function uploadImage(baseUrl, buffer, filename, mimeType = 'image/png') {
  const form = new FormData()
  form.set('image', new Blob([buffer], { type: mimeType }), filename || `${randomUUID()}.png`)
  form.set('overwrite', 'true')
  const response = await fetch(`${baseUrl}/upload/image`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) throw new Error(`上传参考图到 ComfyUI 失败（HTTP ${response.status}）`)
  const data = await response.json()
  return data.name
}

async function pickCheckpoint(baseUrl, preferred) {
  const response = await fetch(`${baseUrl}/object_info/CheckpointLoaderSimple`, { signal: AbortSignal.timeout(10000) })
  if (!response.ok) return preferred || DEFAULT_COMFY_MODEL
  const info = await response.json()
  const list = info?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0] || []
  if (!list.length) throw new Error('远程 ComfyUI 未安装任何 Checkpoint 绘图模型')
  if (preferred && list.includes(preferred)) return preferred
  return list[0]
}

function buildWorkflow({ checkpoint, prompt, negativePrompt, width, height, inputName, maskName, seed }) {
  const workflow = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: negativePrompt || DEFAULT_NEGATIVE_PROMPT, clip: ['1', 1] } },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'framemark', images: ['6', 0] } },
  }

  let latentNode = '4'
  let denoise = 1.0
  let steps = 28

  if (inputName && maskName) {
    workflow['10'] = { class_type: 'LoadImage', inputs: { image: inputName } }
    workflow['11'] = { class_type: 'LoadImage', inputs: { image: maskName } }
    workflow['4'] = {
      class_type: 'VAEEncodeForInpaint',
      inputs: { pixels: ['10', 0], vae: ['1', 2], mask: ['11', 1], grow_mask_by: 6 },
    }
    denoise = 0.88
    steps = 26
  } else if (inputName) {
    workflow['10'] = { class_type: 'LoadImage', inputs: { image: inputName } }
    workflow['12'] = {
      class_type: 'ImageScale',
      inputs: { image: ['10', 0], upscale_method: 'lanczos', width, height, crop: 'center' },
    }
    workflow['4'] = { class_type: 'VAEEncode', inputs: { pixels: ['12', 0], vae: ['1', 2] } }
    denoise = 0.65
    steps = 26
  } else {
    workflow['4'] = { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } }
  }

  workflow['5'] = {
    class_type: 'KSampler',
    inputs: {
      seed: seed ?? Math.floor(Math.random() * 2147483647),
      steps,
      cfg: 6.5,
      sampler_name: 'dpmpp_2m',
      scheduler: 'karras',
      denoise,
      model: ['1', 0],
      positive: ['2', 0],
      negative: ['3', 0],
      latent_image: [latentNode, 0],
    },
  }
  return workflow
}

async function generateImage({ host, port = DEFAULT_IMAGE_PORT, checkpoint, prompt, negativePrompt, size, references = [], mask = null }) {
  if (!validUpscaleHost(host)) throw new Error('请在「AI 接口」填写有效的图像生成 SSH 主机名')
  const remotePort = Number(port)
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) throw new Error('请填写有效的 ComfyUI 端口')

  const task = queue.then(async () => {
    const localPort = await ensureTunnel(host, remotePort)
    const baseUrl = `http://127.0.0.1:${localPort}`
    const modelName = await pickCheckpoint(baseUrl, checkpoint)
    const { width, height } = resolveDimensions(size)

    let inputName = null
    let maskName = null
    if (references.length) {
      const ref = references[0]
      inputName = await uploadImage(baseUrl, ref.bytes, ref.filename, ref.mimeType)
    }
    if (mask) {
      maskName = await uploadImage(baseUrl, mask, `mask-${randomUUID()}.png`, 'image/png')
    }

    const workflow = buildWorkflow({
      checkpoint: modelName,
      prompt,
      negativePrompt,
      width,
      height,
      inputName,
      maskName,
    })

    const submit = await fetch(`${baseUrl}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow }),
      signal: AbortSignal.timeout(30000),
    })
    if (!submit.ok) {
      const errText = await submit.text().catch(() => '')
      throw new Error(`提交 ComfyUI 绘图任务失败：${errText || `HTTP ${submit.status}`}`)
    }
    const { prompt_id: promptId } = await submit.json()
    if (!promptId) throw new Error('ComfyUI 未返回任务 ID')

    const deadline = Date.now() + 5 * 60 * 1000
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 600))
      const historyRes = await fetch(`${baseUrl}/history/${encodeURIComponent(promptId)}`, { signal: AbortSignal.timeout(10000) })
      if (!historyRes.ok) continue
      const history = await historyRes.json()
      const entry = history?.[promptId]
      if (!entry) continue
      if (entry.status?.status_str === 'error') {
        throw new Error('ComfyUI 绘图执行失败，请检查远程日志')
      }
      const images = entry.outputs?.['7']?.images
      if (Array.isArray(images) && images.length) {
        const file = images[0]
        const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder || '', type: file.type || 'output' })
        const imageRes = await fetch(`${baseUrl}/view?${query}`, { signal: AbortSignal.timeout(30000) })
        if (!imageRes.ok) throw new Error(`取回 ComfyUI 生成图片失败（HTTP ${imageRes.status}）`)
        return Buffer.from(await imageRes.arrayBuffer())
      }
    }
    throw new Error('ComfyUI 绘图超时')
  })
  queue = task.catch(() => {})
  return task
}

function closeTunnels() {
  for (const entry of tunnels.values()) entry.close()
  tunnels.clear()
}

module.exports = {
  DEFAULT_IMAGE_HOST,
  DEFAULT_IMAGE_PORT,
  DEFAULT_COMFY_MODEL,
  generateImage,
  closeTunnels,
}
