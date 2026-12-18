const { validateH3Input } = require('./h3-prompt.cjs')
const net = require('node:net')
const { spawn, execFile } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { promisify } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')

const exec = promisify(execFile)
const modelName = 'FrameMark-H3-Q3'
const { encodeHost, renderHost } = require('./machine-defaults.cjs')
const defaults = {
  h3EncodeHost: encodeHost, h3EncodePort: 8194,
  h3RenderHost: renderHost, h3RenderPort: 8190,
  h3RestartScript: 'D:/ComfyUI-H3/start-h3.ps1',
}
const localConfig = config => ({ ...defaults, ...config, videoBackend: config.videoBackend || (config.videoModel ? 'ark' : renderHost ? 'h3-split' : 'vgenv') })
const isLocal = config => ['h3-single', 'h3-split'].includes(localConfig(config).videoBackend)
const canvas = { '16:9': [832, 480], '9:16': [480, 832], '1:1': [480, 480] }
const model = {
  model_name: modelName, display_name: '本地 MiniMax H3 Q3', provider_key: 'local-h3',
  resolutions: ['480p'], duration_seconds: [3, 4, 5, 6, 7, 8, 9, 10, 12, 15],
  aspect_ratios: Object.keys(canvas), supports_audio: true, supports_video_reference: true,
}

function machines(config) {
  const render = { host: config.h3RenderHost, port: Number(config.h3RenderPort) }
  const encode = config.videoBackend === 'h3-split'
    ? { host: config.h3EncodeHost, port: Number(config.h3EncodePort) } : render
  return { encode, render }
}

function validLaunchScript(script) {
  return typeof script === 'string' && /^[A-Z]:\/[a-z0-9_.\/-]+\.ps1$/i.test(script) && !script.includes('..')
}

function validateConfig(config) {
  if (!['ark', 'h3-single', 'h3-split', 'compshare', 'autodl', 'vgenv'].includes(config.videoBackend)) throw new Error('请选择有效的视频生成模式')
  if (!isLocal(config)) return
  const { encode, render } = machines(config)
  for (const { host, port } of [encode, render]) {
    if (!/^[a-z0-9][a-z0-9._-]{0,62}$/i.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('请输入有效的 SSH 主机名和 ComfyUI 端口')
    }
  }
  if (config.videoBackend === 'h3-split' && encode.host === render.host) throw new Error('双机模式需要两个不同的 SSH 主机')
  if (config.videoBackend === 'h3-single' && !validLaunchScript(config.h3RestartScript)) {
    throw new Error('请填写 Windows ComfyUI 重启脚本的绝对路径')
  }
}

function sshArgs(host) {
  return ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=5',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2',
    ...(renderHost && host === renderHost ? ['-o', 'ProxyJump=none'] : [])]
}

async function freePort() {
  const listener = net.createServer()
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve))
  return new Promise((resolve, reject) => {
    const { port } = listener.address()
    listener.close(error => error ? reject(error) : resolve(port))
  })
}

const node = (class_type, inputs) => ({ class_type, inputs })
const videoVae = () => node('VAELoader', { vae_name: 'minimax_h3_video_vae_int8_convrot.safetensors' })
function encodingGraph({ prompt, dimensions, cache, images, video }) {
  const inputs = { clip: ['1', 0], vae: ['3', 0], prompt, ref_image_size: 'match', ...dimensions }
  const graph = {
    1: node('CLIPLoaderGGUF', { clip_name: 'qwen3vl-32B-MiniMax-H3-Q2_K.gguf', type: 'minimax' }),
    3: videoVae(),
    15: node('MiniMaxH3ReferenceToVideo', inputs),
    30: node('H3SaveReferenceConditioning', { conditioning: ['15', 0], filename: cache }),
  }
  images.forEach((filename, index) => {
    const id = String(100 + index)
    graph[id] = node('LoadImage', { image: filename })
    inputs['ref_images.ref_image_' + index] = [id, 0]
  })
  if (video) {
    graph[11] = node('LoadVideo', { file: video })
    graph[12] = node('GetVideoComponents', { video: ['11', 0] })
    inputs['ref_videos.ref_video_0'] = ['12', 0]
  }
  return graph
}

function renderGraph({ dimensions, cache, seed, id }) {
  return {
    2: node('UnetLoaderGGUF', { unet_name: 'MiniMax-H3-Ref2VA-Pruned-Q3_K_M.gguf' }),
    3: videoVae(),
    4: node('VAELoader', { vae_name: 'minimax_h3_audio_vae_fp32.safetensors' }),
    5: node('LoraLoaderModelOnly', { model: ['2', 0], lora_name: 'minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors', strength_model: 1 }),
    7: node('MiniMaxH3SigmaShift', { model: ['5', 0], shift_video: 12, shift_audio: 3 }),
    8: node('RandomNoise', { noise_seed: seed }),
    9: node('KSamplerSelect', { sampler_name: 'euler' }),
    10: node('BasicScheduler', { model: ['7', 0], scheduler: 'simple', steps: 8, denoise: 1 }),
    15: node('H3LoadReferenceConditioning', { filename: cache }),
    16: node('BasicGuider', { model: ['7', 0], conditioning: ['15', 0] }),
    17: node('SamplerCustomAdvanced', { noise: ['8', 0], guider: ['16', 0], sampler: ['9', 0], sigmas: ['10', 0], latent_image: ['22', 0] }),
    18: node('VAEDecodeTiled', { samples: ['17', 0], vae: ['3', 0], tile_size: 512, overlap: 64, temporal_size: 32, temporal_overlap: 8 }),
    19: node('VAEDecodeAudio', { samples: ['17', 0], vae: ['4', 0] }),
    20: node('CreateVideo', { images: ['18', 0], audio: ['19', 0], fps: 24, codec: 'h264' }),
    21: node('SaveVideo', { video: ['20', 0], filename_prefix: 'framemark_h3/' + id, format: 'mp4', 'format.codec': 'h264' }),
    22: node('EmptyMiniMaxH3LatentAV', dimensions),
  }
}

function createLocalH3() {
  const controller = new AbortController()
  const tunnels = new Map()
  const serviceOperations = new Map()
  let queue = Promise.resolve()
  const wait = ms => delay(ms, undefined, { signal: controller.signal })

  async function openTunnel({ host, port }) {
    const local = await freePort()
    controller.signal.throwIfAborted()
    const child = spawn('ssh', [...sshArgs(host), '-T', '-n', '-N', '-o', 'ExitOnForwardFailure=yes',
      '-L', `127.0.0.1:${local}:127.0.0.1:${port}`, '--', host], { stdio: 'ignore', windowsHide: true })
    const origin = 'http://127.0.0.1:' + local
    let exited = false
    child.once('error', () => { exited = true })
    child.once('exit', () => { exited = true })
    try {
      for (let i = 0; i < 30 && !exited; i++) {
        await wait(200)
        try {
          const response = await fetch(origin + '/queue', { signal: AbortSignal.timeout(500) })
          if (response.ok) {
            await response.body.cancel()
            return { origin, child }
          }
        } catch {}
      }
      throw new Error(`${host} 的 ComfyUI 连接失败（端口 ${port}）`)
    } catch (error) {
      child.kill()
      throw error
    }
  }

  function connect(machine) {
    const key = machine.host + ':' + machine.port
    if (!tunnels.has(key)) {
      const attempt = openTunnel(machine)
      tunnels.set(key, attempt)
      const remove = () => { if (tunnels.get(key) === attempt) tunnels.delete(key) }
      attempt.then(({ child }) => child.once('exit', remove), remove)
    }
    return tunnels.get(key)
  }

  async function request(machine, route, init, timeout = 8000) {
    const { origin } = await connect(machine)
    const response = await fetch(origin + route, {
      ...init, redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]),
    })
    if (!response.ok) {
      const reason = route === '/prompt' && response.status === 400 ? await response.json().catch(() => null) : null
      const message = reason?.error?.message || ''
      const error = new Error(`${machine.host} 的 ComfyUI 请求失败（HTTP ${response.status}）${message ? '：' + String(message).slice(0, 240) : ''}`)
      error.status = response.status
      if (!response.bodyUsed) await response.body.cancel()
      throw error
    }
    return response
  }
  const json = async (machine, route, init, timeout) => (await request(machine, route, init, timeout)).json()
  const post = (machine, route, data) => json(machine, route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }, 30000)
  function getQueue(machine) { return json(machine, '/queue') }

  async function upload(machine, name, contents, type, subfolder = '') {
    const body = new FormData()
    body.set('image', new Blob([contents]), name)
    body.set('type', type)
    body.set('subfolder', subfolder)
    body.set('overwrite', 'true')
    const saved = await json(machine, '/upload/image', { method: 'POST', body }, 120000)
    if (saved.name !== name || (saved.subfolder || '') !== subfolder) throw new Error('ComfyUI 保存素材路径不一致')
    return subfolder ? subfolder + '/' + name : name
  }

  async function view(machine, filename, subfolder) {
    const query = new URLSearchParams({ filename, subfolder, type: 'output' })
    const response = await request(machine, '/view?' + query, undefined, 120000)
    return Buffer.from(await response.arrayBuffer())
  }

  function runGraph(machine, graph, promptId, report, submit) {
    return require('./voice/resident.cjs').withVideo(machine.host,
      () => executeGraph(machine, graph, promptId, report, submit))
  }

  async function executeGraph(machine, graph, promptId, report, submit) {
    const { origin } = await connect(machine)
    const clientId = promptId
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws?clientId=' + clientId)
    socket.addEventListener('message', event => {
      if (typeof event.data !== 'string') return
      try {
        const { type, data } = JSON.parse(event.data)
        if (data?.prompt_id !== promptId || type !== 'progress' || !(data.max > 0)) return
        report({ status: 'RUNNING', progress_steps: [data.value, data.max], queue_position: null })
      } catch {}
    })
    try {
      if (submit) {
        // Both trial servers accept a client-supplied prompt ID. Persist it before posting.
        try {
          const accepted = await post(machine, '/prompt', { prompt: graph, client_id: clientId, prompt_id: promptId })
          if (accepted.prompt_id !== promptId) throw new Error('ComfyUI 未使用已记录的任务编号，请在机器队列核对')
        } catch (error) {
          if (error.status && error.status !== 409) throw error
          if (stateUnknown(error)) report({ status: 'QUEUED', queue_position: null })
          else throw error
        }
      }
      let missing = 0
      let unavailable = 0
      while (true) {
        controller.signal.throwIfAborted()
        let completed, state
        try {
          completed = (await json(machine, '/history/' + promptId))[promptId]
          if (!completed) state = await getQueue(machine)
          unavailable = 0
        } catch (error) {
          if (++unavailable >= 20) throw error
          await wait(3000)
          continue
        }
        if (completed) {
          if (completed.status?.status_str !== 'success') {
            const detail = completed.status?.messages?.find(([type]) => type === 'execution_error')?.[1]?.exception_message
            throw new Error(`${machine.host} 执行失败${detail ? '：' + String(detail).slice(0, 240) : ''}`)
          }
          return completed.outputs
        }
        const running = state.queue_running.some(item => item[1] === promptId)
        const pending = [...state.queue_pending].sort((a, b) => a[0] - b[0]).findIndex(item => item[1] === promptId)
        if (running || pending >= 0) {
          missing = 0
          report({ status: running ? 'RUNNING' : 'QUEUED', queue_position: pending >= 0 ? pending + 1 : null })
        } else if (++missing >= 5) throw new Error(`${machine.host} 的队列和历史中未找到任务 ${promptId}，请核对机器上的记录`)
        await wait(2200)
      }
    } finally {
      socket.close()
    }
  }

  function stateUnknown(error) {
    return !error.status && ['TypeError', 'TimeoutError', 'AbortError'].includes(error.name) || error.status === 409
  }

  async function launchService(machine, script, restarting = false) {
    const pending = serviceOperations.get(machine.host)
    if (pending) {
      if (!restarting) return pending
      await pending
    }
    const action = restarting ? '重启' : '启动'
    const task = (async () => {
      try {
        await exec('ssh', [...sshArgs(machine.host), '--', machine.host, 'powershell', '-NoProfile',
          '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...(restarting ? ['-Restart'] : [])],
        { timeout: 45000, windowsHide: true, signal: controller.signal })
      } catch {
        throw new Error(`${machine.host} 无法${action} ComfyUI，请检查 SSH 连接和启动脚本`)
      }
      const deadline = Date.now() + 75000
      while (Date.now() < deadline) {
        try { await getQueue(machine); return } catch { await wait(1500) }
      }
      throw new Error(`${machine.host} 的 ComfyUI ${action}后未响应，请检查生成机`)
    })()
    serviceOperations.set(machine.host, task)
    try {
      await task
    } finally {
      if (serviceOperations.get(machine.host) === task) serviceOperations.delete(machine.host)
    }
  }

  function startRender(config) {
    validateConfig(config)
    if (!validLaunchScript(config.h3RestartScript)) throw new Error('请填写 Windows ComfyUI 启动脚本的绝对路径')
    return launchService(machines(config).render, config.h3RestartScript)
  }

  async function restart(machine, script, report) {
    while (true) {
      const state = await getQueue(machine)
      if (!state.queue_running.length && !state.queue_pending.length) break
      report({ status: 'QUEUED' })
      await wait(3000)
    }
    report({ status: 'RUNNING' })
    await launchService(machine, script, true)
  }

  async function generate(config, input, previous, report, checkpoint) {
    const { encode, render } = machines(config)
    const [width, height] = canvas[input.aspectRatio]
    const dimensions = { width, height, length: input.durationSeconds * 24 + 1 }
    const cache = input.id + '.safetensors'
    const stage = (phase, machine) => report({ phase, machine: machine.host, status: 'RUNNING', progress_steps: null, queue_position: null })

    if (!previous.renderId && !previous.readyToRender) {
      stage('encode', encode)
      const encodeId = previous.encodeId || randomUUID()
      let graph
      if (!previous.encodeId) {
        const prompt = validateH3Input(input.prompt, input.images.length, Boolean(input.video), input.useOriginalPrompt)
        const images = []
        for (const [index, image] of input.images.entries()) {
          images.push(await upload(encode, `${input.id}-image-${index}${image.extension}`, await image.read(), 'input'))
        }
        const video = input.video
          ? await upload(encode, input.id + '-source' + input.video.extension, await input.video.read(), 'input') : null
        graph = encodingGraph({ prompt, dimensions, cache, images, video })
        checkpoint({ encodeId })
      }
      if (!previous.encodingComplete) {
        await runGraph(encode, graph, encodeId, report, !previous.encodeId)
        checkpoint({ encodingComplete: true })
      }

      if (config.videoBackend === 'h3-split') {
        stage('transfer', render)
        const bytes = await view(encode, cache, 'conditioning')
        await upload(render, cache, bytes, 'output', 'conditioning')
        const received = await view(render, cache, 'conditioning')
        const digest = bytes => createHash('sha256').update(bytes).digest('hex')
        if (!bytes.length || digest(bytes) !== digest(received)) throw new Error('编码缓存传输校验失败')
      } else {
        stage('release', render)
        await restart(render, config.h3RestartScript, report)
      }
      checkpoint({ readyToRender: true })
    }

    stage('render', render)
    const renderId = previous.renderId || randomUUID()
    if (!previous.renderId) checkpoint({ renderId })
    const result = await runGraph(render, renderGraph({ dimensions, cache, seed: input.seed, id: input.id }), renderId, report, !previous.renderId)
    stage('download', render)
    const output = Object.values(result || {}).flatMap(node => Object.values(node).flat()).find(item => item?.type === 'output' && item.filename?.endsWith('.mp4'))
    if (!output || output.subfolder !== 'framemark_h3' || !output.filename.startsWith(input.id + '_')) throw new Error('ComfyUI 没有返回本任务的视频文件')
    const bytes = await view(render, output.filename, output.subfolder)
    if (bytes.subarray(4, 8).toString() !== 'ftyp') throw new Error('ComfyUI 返回的视频文件无效')
    return bytes
  }

  function schedule(task) {
    const next = queue.then(() => { controller.signal.throwIfAborted(); return task() })
    queue = next.catch(() => {})
    return next
  }

  async function machineStatus(config) {
    if (!isLocal(config)) return []
    const { encode, render } = machines(config)
    const roles = config.videoBackend === 'h3-split' ? [['encode', encode], ['render', render]] : [['single', render]]
    return Promise.all(roles.map(async ([role, machine]) => {
      try {
        const state = await getQueue(machine)
        return { role, ...machine, online: true, running: state.queue_running.length, pending: state.queue_pending.length }
      } catch {
        return { role, ...machine, online: false }
      }
    }))
  }

  function close() {
    controller.abort()
    for (const attempt of tunnels.values()) attempt.then(({ child }) => child.kill(), () => {})
  }
  return { generate, machineStatus, startRender, schedule, close }
}

module.exports = { createLocalH3, localConfig, validateConfig, isLocal, model, modelName, sshArgs }
