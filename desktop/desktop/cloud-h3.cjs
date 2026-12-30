const { setTimeout: delay } = require('node:timers/promises')
const { lookup } = require('node:dns')
const { Agent } = require('undici')
const { defaultVgenvTier, vgenvModelName, vgenvTiers, vgenvResolutions, vgenvUpscaleSource, vgenvDeoilAvailable, normalizeVideoModelName } = require('./vgenv-model.mjs')

const vgenvVideos = '/v4/videos'
const vgenvQuote = vgenvVideos + '/quote'
const vgenvModels = '/v4/models'
const specs = {
  compshare: {
    key: 'compshareApiKey',
    origin: 'https://cp.compshare.cn',
    submit: '/minimax/v2/video_generation',
    query: '/minimax/v2/query/video_generation/',
    model: {
      model_name: 'MiniMax-H3', display_name: '优云智算 MiniMax H3', provider_key: 'compshare',
      resolutions: ['480p', '768p', '1080p', '2k', '4k'],
      duration_seconds: Array.from({ length: 12 }, (_, i) => i + 4),
      aspect_ratios: ['16:9', '9:16', '1:1', '21:9', '4:3', '3:4'],
      supports_audio: true, supports_first_last_frame: true, supports_video_reference: true,
    },
  },
  autodl: {
    key: 'autodlApiKey',
    origin: 'https://autodl.art',
    submit: '/api/v1/comfyui/comfyui_workflow/',
    query: '/api/v1/comfyui/comfyui_workflow/result/',
    model: {
      model_name: 'AutoDL-MiniMax-H3', display_name: 'AutoDL MiniMax H3', provider_key: 'autodl',
      resolutions: ['480p', '768p'],
      duration_seconds: Array.from({ length: 15 }, (_, i) => i + 1),
      aspect_ratios: ['16:9', '9:16', '1:1'],
      supports_audio: true, supports_first_last_frame: true, supports_video_reference: false,
    },
  },
  vgenv: {
    key: 'vgenvApiKey',
    origin: 'https://api.vgenv.com',
    submit: vgenvVideos,
    query: vgenvVideos + '/',
    model: {
      model_name: vgenvModelName, display_name: 'vgenv · MiniMax H3 Base', provider_key: 'vgenv',
      resolutions: vgenvResolutions(),
      duration_seconds: Array.from({ length: 12 }, (_, i) => i + 4),
      aspect_ratios: ['16:9', '9:16', '1:1', '21:9', '4:3', '3:4', '3:2', '2:3'],
      supports_audio: true, supports_first_last_frame: true, supports_video_reference: true,
    },
  },
}

const mime = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
}
const limits = { image: 30, video: 50, audio: 15 }
const MiB = 1024 * 1024
const inputError = message => Object.assign(new Error(message), { status: 422 })
const providerFor = key => Object.hasOwn(specs, key) ? specs[key] : undefined
function cloudProviderForModel(name) {
  const modelName = normalizeVideoModelName(name)
  return Object.values(specs).find(provider => provider.model.model_name === modelName)
}
const safeCode = code => typeof code === 'string' && /^[A-Z0-9_]{1,80}$/.test(code) ? `（${code}）` : ''

function compshareError(result, key) {
  const error = result?.error
  const numericCode = Number(result?.RetCode)
  const code = Number.isSafeInteger(numericCode) && numericCode !== 0 ? numericCode : null
  if (result?.type !== 'error' && !error && !code) return null
  const rawMessage = error?.message ?? (typeof error === 'string' ? error : result.Message)
  const msg = typeof rawMessage === 'string' ? rawMessage.split(key).join('[已隐藏]')
    .replace(/data:[^\s"']+/gi, '[素材数据]').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 220) : ''
  const id = result.request_id ?? result.request_uuid
  const requestId = typeof id === 'string' && id !== key && /^[\w-]{1,80}$/.test(id) ? `（请求 ${id}）` : ''
  return `优云${code ? `错误 ${code}` : '拒绝请求'}${msg ? `：${msg}` : ''}${requestId}`
}

function videoPlan(providerKey, { prompt, resolution, duration, ratio, images, videos, audio, first, last, seed, generateAudio, tier, deoil, combatEnhancement, motionSpeed }) {
  const { model } = providerFor(providerKey)
  if (!model.resolutions.includes(resolution) || !model.duration_seconds.includes(duration) || !model.aspect_ratios.includes(ratio)) {
    throw inputError('所选云模型不支持当前清晰度、时长或画幅')
  }
  const promptLength = providerKey === 'vgenv' ? [...prompt.trim()].length : prompt.length
  if (promptLength > ({ compshare: 7000, autodl: 10000, vgenv: 30000 })[providerKey]) throw inputError('视频提示词超出服务商长度限制')
  if (images.length > 9 || videos.length > 3 || audio.length > 3 || images.length + videos.length + audio.length > 12) {
    throw inputError('参考素材数量超出服务商限制')
  }
  if (last && !first) throw inputError('设置尾帧前请先选择首帧')
  if (first && (images.length || videos.length || audio.length)) throw inputError('首尾帧模式与普通参考素材不能混用')
  if (first && first === last) throw inputError('首帧和尾帧请选择不同的图片')
  if (audio.length && !images.length && !videos.length) throw inputError('请为参考音频配一张参考图')
  if (providerKey === 'vgenv') {
    tier ??= defaultVgenvTier
    if (deoil !== undefined && typeof deoil !== 'boolean') throw inputError('去油优化开关无效')
    if (combatEnhancement != null && typeof combatEnhancement !== 'boolean') throw inputError('武打增强开关无效')
    if (combatEnhancement) {
      if (tier === 'swift') throw inputError('vgenv 极速档不支持武打增强，请切换档位')
      motionSpeed ??= 3
      if (!Number.isInteger(motionSpeed) || motionSpeed < -10 || motionSpeed > 10) throw inputError('动作速度须为 -10 至 10 的整数')
    }
    if (!vgenvTiers.some(option => option.value === tier)) throw inputError('请选择有效的 vgenv 视频档位')
    if (!vgenvResolutions(tier).includes(resolution)) throw inputError('vgenv 1K、2K 请选择快速、标准或高质量档')
    if (promptLength < 5) throw inputError('vgenv 视频提示词至少需要 5 个字符')
    if (videos.length > 1 || audio.length > 2) throw inputError('vgenv 最多支持 1 个参考视频和 2 段参考音频')
    if (seed != null && (!Number.isSafeInteger(seed) || seed < 0 || seed > 281474976710654)) throw inputError('vgenv 随机种子超出支持范围')
  }
  if (providerKey === 'autodl') {
    if (videos.length) throw inputError('当前 AutoDL 工作流不支持参考视频')
    if (first && !last) throw inputError('AutoDL 首尾帧模式需要两张图片')
    if (audio.length && (duration > 10 || ratio === '1:1')) throw inputError('AutoDL 音频驱动支持横屏或竖屏，最长 10 秒')
    if (seed != null && (!Number.isSafeInteger(seed) || seed < 1 || seed > 999999999999999)) throw inputError('AutoDL 随机种子超出支持范围')
  }
  let workflow
  if (providerKey === 'autodl') {
    if (first) workflow = 'minimax_h3_lightx2v'
    else if (audio.length) workflow = 'minimax_h3_image_audio_to_video_v2'
    else if (images.length) workflow = duration > 10 ? 'minimax_h3_lightx2v_v5_15s' : 'minimax_h3_lightx2v_v5'
    else workflow = 'minimax_h3_lightx2v_no_pic'
  }
  return { prompt, resolution, duration, ratio, images, videos, audio, first, last, seed, generateAudio, workflow, tier,
    ...(providerKey === 'vgenv' && { deoil: vgenvDeoilAvailable(tier, resolution, combatEnhancement) && deoil !== false }),
    ...(providerKey === 'vgenv' && combatEnhancement && { combatEnhancement, motionSpeed }) }
}

const preflight = new Map([
  [vgenvQuote, '询价'], [vgenvModels, '查询模型'], ['/v1/credits', '查询余额'],
])
const transientCodes = new Set(['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'ECONNREFUSED',
  'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'])

function networkFailure(error) {
  const code = error.cause?.code || error.code
  if (/^net::ERR_(?:CONNECTION_(?:RESET|CLOSED|ABORTED)|NETWORK_CHANGED|INTERNET_DISCONNECTED|HTTP2_PROTOCOL_ERROR|EMPTY_RESPONSE)$/.test(error.message)) return '连接中断'
  if (error.name === 'TimeoutError' || error.message === 'net::ERR_TIMED_OUT' || code === 'ETIMEDOUT' || String(code).endsWith('_TIMEOUT')) return '连接超时'
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return '域名解析失败'
  if (['ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE'].includes(code)) return '连接中断'
  if (transientCodes.has(code) || error.message === 'fetch failed') return '连接失败'
  return ''
}

const quoteBackoff = [400, 1600, 4000, 10000]
const submitBackoff = [600, 2000]

// The vgenv quote checks image roles, not pixels. Keep all inputs and roles,
// but avoid sending the full Base64 images twice. Never modify the create body.
function vgenvQuoteBody(body) {
  if (!body.includes('data:image/')) return body
  const quote = JSON.parse(body)
  for (const item of [...(quote.reference_images || []), ...(quote.frame_images || [])]) {
    if (item.image_url?.url?.startsWith('data:image/')) {
      item.image_url.url = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    }
  }
  return JSON.stringify(quote)
}

function createCloudH3(fetchRequest, readAsset, fetchVgenvAlternate) {
  const controller = new AbortController()
  const signal = controller.signal
  const timeout = ms => AbortSignal.any([signal, AbortSignal.timeout(ms)])
  const vgenvAgent = new Agent({
    // Undici's 4s default closes the connection between our 5s status checks.
    keepAliveTimeout: 15000,
    connect: {
      lookup: (host, options, callback) => lookup(host, { ...options, order: 'ipv4first' }, callback),
    },
  })
  // A dual-stack TCP connection can win the race but fail during the TLS handshake.
  const ipv4Agent = new Agent({ keepAliveTimeout: 15000, connect: { family: 4 } })
  const routes = [
    { fetcher: fetchRequest, dispatcher: vgenvAgent },
    { fetcher: fetchRequest, dispatcher: ipv4Agent },
  ]
  if (fetchVgenvAlternate) routes.push({ fetcher: fetchVgenvAlternate })

  async function request(providerKey, key, pathname, payload, idempotencyKey, method = payload ? 'POST' : 'GET', options = {}) {
    const check = providerKey === 'vgenv' && !idempotencyKey && preflight.get(pathname)
    const quote = check && pathname === vgenvQuote && method === 'POST'
    // V4 deduplicates creates within a project by Idempotency-Key. Retry only
    // the identical, already serialized request with the original key.
    const create = providerKey === 'vgenv' && method === 'POST' && pathname === specs.vgenv.submit
      && typeof idempotencyKey === 'string' && Boolean(idempotencyKey.trim())
    const backoff = create ? submitBackoff : quote ? quoteBackoff : check ? [400, 800] : []
    const deadline = quote ? Date.now() + 90000 : create ? Date.now() + 180000 : Infinity
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) throw signal.reason
      const route = quote || create ? ((options.route ?? 0) + attempt) % routes.length : 0
      const { fetcher, dispatcher } = providerKey === 'vgenv' ? routes[route] : { fetcher: fetchRequest }
      try {
        const result = await send(providerKey, key, pathname, payload, idempotencyKey, method, fetcher, dispatcher, deadline)
        return quote ? route : result
      } catch (error) {
        const reason = networkFailure(error)
        if (signal.aborted) throw error
        const code = error.cause?.code || error.code
        const pause = backoff[attempt]
        const interrupted = reason && (!code || transientCodes.has(code) || code === 'ENOTFOUND' || reason === '连接超时')
        const temporary = (quote || create) && [408, 500, 502, 503, 504, 520, 522, 524].includes(error.httpStatus)
        if (pause && (interrupted || temporary) && Date.now() + pause < deadline) {
          options.onRetry?.(attempt + 1, backoff.length)
          await delay(pause, undefined, { signal })
          continue
        }
        if (!reason) throw error
        const stage = check || (method === 'GET' ? '查询任务' : method === 'DELETE' ? '取消任务'
          : pathname.startsWith('/v1/assets/') ? '准备素材' : '提交任务')
        throw new Error(`${providerKey === 'vgenv' ? 'vgenv' : providerFor(providerKey).model.display_name} ${stage}${reason}`, { cause: error })
      }
    }
  }

  async function send(providerKey, key, pathname, payload, idempotencyKey, method, fetcher, dispatcher, deadline) {
    const provider = providerFor(providerKey)
    const headers = { Authorization: providerKey === 'autodl' ? key : 'Bearer ' + key, Accept: 'application/json' }
    if (payload) headers['Content-Type'] = 'application/json'
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
    const statusQuery = providerKey === 'vgenv' && method === 'GET' && pathname.startsWith(provider.query)
    const remaining = Math.max(1, deadline - Date.now())
    const response = await fetcher(provider.origin + pathname, {
      ...(dispatcher && { dispatcher }), method, headers, body: payload, redirect: 'error',
      signal: timeout(Math.min(remaining, statusQuery ? 15000 : 60000)),
    })
    if (!response.ok) {
      const detail = providerKey === 'compshare' && idempotencyKey
        ? compshareError(await response.json().catch(() => null), key) : null
      const vgenvError = providerKey === 'vgenv' ? await response.json().catch(() => null) : null
      const code = vgenvError?.code ?? vgenvError?.error?.code
      const providerCode = safeCode(code)
      if (!response.bodyUsed) await response.body?.cancel()
      const reason = [401,403].includes(response.status) ? '，请检查接口密钥及账户权限' : response.status === 402 ? '，项目余额不足' : ''
      if (code === 'DEOIL_CONFIGURATION_UNAVAILABLE') {
        throw Object.assign(inputError('vgenv 当前规格无法去油，请关闭去油优化后重试'), { rejected: true })
      }
      const unavailable = code === 'UNSUPPORTED_CONFIGURATION'
      const error = new Error(unavailable ? 'vgenv 暂不支持这组参数，请调整档位或分辨率'
        : detail || `${provider.model.display_name} 接口返回 HTTP ${response.status}${providerCode}${reason}`)
      error.httpStatus = response.status
      error.rejected = response.status >= 400 && response.status < 500 && response.status !== 408
      throw error
    }
    const result = await response.json().catch(error => {
      if (networkFailure(error)) throw error
      throw new Error('服务商返回了无法读取的响应')
    })
    if (providerKey === 'autodl' && result.code !== 'Success') {
      throw Object.assign(new Error('AutoDL 未受理请求，请检查接口密钥、账户和工作流设置'), { rejected: true })
    }
    return result
  }

  async function balance(key) {
    const result = await request('compshare', key, '/minimax/v2/query/point_usage_summary')
    if (typeof result.available_points !== 'number') throw new Error('优云智算未返回可用积分')
    return result.available_points
  }

  async function testVgenv(key) {
    const result = await request('vgenv', key, '/v1/credits')
    if (!Array.isArray(result.data)) throw new Error('vgenv 未返回项目余额')
  }

  async function uploadVgenvAsset(url, kind, key, window = undefined) {
    const { extension, bytes } = await readAsset(url, kind, limits[kind] * MiB, undefined, window)
    const contentType = mime[extension] || (extension === '.wav' ? 'audio/wav' : '')
    if (kind === 'video' ? contentType !== 'video/mp4' : !['audio/mpeg', 'audio/wav'].includes(contentType)) {
      throw inputError('vgenv 的视频参考需用 MP4，音频参考需用 MP3 或 WAV')
    }
    const { asset, upload } = await request('vgenv', key, '/v1/assets/uploads', JSON.stringify({
      fileName: 'reference' + extension, contentType, sizeBytes: bytes.length,
    }))
    if (!asset?.id || !upload?.url || !URL.canParse(upload.url)) throw new Error('vgenv 未返回素材上传地址')
    const target = new URL(upload.url)
    if (target.protocol !== 'https:' || target.username || target.password) throw new Error('vgenv 素材上传地址无效')
    const headers = new Headers(upload.headers || {})
    headers.delete('Authorization')
    headers.delete('X-API-Key')
    const uploaded = await fetchRequest(target.href, { dispatcher: vgenvAgent, method: 'PUT', headers, body: bytes, redirect: 'error', signal: timeout(120000) })
      .catch(error => {
        const reason = networkFailure(error)
        if (!reason) throw error
        throw new Error('vgenv 上传素材' + reason, { cause: error })
      })
    await uploaded.body?.cancel()
    if (!uploaded.ok) throw new Error(`vgenv 素材上传失败（HTTP ${uploaded.status}）`)
    const ready = await request('vgenv', key, '/v1/assets/' + encodeURIComponent(asset.id) + '/complete', undefined, undefined, 'POST')
    if (ready.status !== 'ready') throw new Error('vgenv 素材未就绪')
    return { asset_id: asset.id }
  }

  async function vgenvConfigurations(key) {
    const catalog = await request('vgenv', key, vgenvModels)
    const models = catalog.data ?? catalog.models
    const base = Array.isArray(models) && models.find(item => (item.id ?? item.model) === 'base')
    if (!Array.isArray(base?.configurations)) throw new Error('无法读取 vgenv 支持的生成规格')
    return base.configurations
  }

  // The provider advertises first-only and first+last as separate configurations
  // under the same mode. A tier supporting upscale alone isn't sufficient.
  async function framePairTiers(key, plan) {
    const source = vgenvUpscaleSource(plan.resolution)
    if (!source) return undefined
    const configurations = await vgenvConfigurations(key)
    const tiers = vgenvTiers.filter(tier => tier.supportsUpscale && configurations.some(config =>
      config.tier === tier.value && config.mode === 'fl2va' && config.upscale === '2x' &&
      config.resolutions?.includes(source) && (!plan.ratio || config.aspect_ratios?.includes(plan.ratio)) &&
      plan.duration >= config.duration?.min && plan.duration <= config.duration?.max &&
      (!plan.combatEnhancement || config.combat_enhancement === true) &&
      config.inputs?.first_frame?.max >= 1 && config.inputs?.last_frame?.max >= 1 &&
      Object.entries(config.inputs).every(([name, range]) =>
        name === 'first_frame' || name === 'last_frame' || !range.min)))
    if (!tiers.length) throw inputError('vgenv 当前不支持这组首尾帧规格，请调整分辨率或时长')
    return tiers.map(tier => tier.value)
  }

  async function prepare(providerKey, plan, key) {
    if (providerKey === 'vgenv' && plan.combatEnhancement) {
      const configurations = await vgenvConfigurations(key)
      // The quote below checks the exact combination of inputs and live availability.
      if (!configurations.some(config =>
        config.tier === plan.tier && config.combat_enhancement === true)) {
        throw inputError('当前 vgenv 档位不支持武打增强，请切换档位或关闭增强')
      }
    }
    let encodedBytes = 0
    async function media(url, kind, label = undefined) {
      if (kind === 'audio' && /^https:\/\/[^\s]+$/i.test(url)) {
        const source = new URL(url)
        if (source.username || source.password) throw inputError('参考音频地址不能包含登录凭据')
        return source.href
      }
      const maxBytes = (providerKey === 'vgenv' && kind === 'image' ? 5 : limits[kind]) * MiB
      const { extension, bytes } = await readAsset(url, kind, maxBytes, label)
      if (!mime[extension]) throw inputError('云模型参考素材格式不受支持')
      encodedBytes += Math.ceil(bytes.length / 3) * 4
      if (encodedBytes > 72 * MiB) throw inputError('参考素材合计太大，请缩小图片或缩短参考视频')
      return 'data:' + mime[extension] + ';base64,' + bytes.toString('base64')
    }
    const images = [], videos = [], audio = []
    for (const url of plan.images) images.push(await media(url, 'image', `参考图 ${images.length + 1}`))
    for (const url of plan.videos) videos.push(providerKey === 'vgenv' ? await uploadVgenvAsset(url, 'video', key, plan.window) : await media(url, 'video'))
    for (const url of plan.audio) audio.push(providerKey === 'vgenv' ? await uploadVgenvAsset(url, 'audio', key) : await media(url, 'audio'))
    const first = plan.first ? await media(plan.first, 'image', '首帧图') : null
    const last = plan.last ? await media(plan.last, 'image', '尾帧图') : null
    let payload
    if (providerKey === 'compshare') {
      const item = (kind, url, role) => ({ type: kind + '_url', [kind + '_url']: { url }, role })
      const content = [{ type: 'text', text: plan.prompt }]
      if (first) {
        content.push(item('image', first, 'first_frame'))
        if (last) content.push(item('image', last, 'last_frame'))
      } else {
        content.push(...images.map(url => item('image', url, 'reference_image')),
          ...videos.map(url => item('video', url, 'reference_video')),
          ...audio.map(url => item('audio', url, 'reference_audio')))
      }
      payload = { model: 'MiniMax-H3', content, ratio: plan.ratio, duration: plan.duration,
        resolution: plan.resolution.toUpperCase(), use_context_ir: true, mute_audio: plan.generateAudio === false }
    } else if (providerKey === 'vgenv') {
      const item = url => ({ type: 'image_url', image_url: { url } })
      const source = vgenvUpscaleSource(plan.resolution)
      payload = plan.creationIntent === 'person_replacement' ? {
        model: 'base', tier: plan.tier, creation_intent: 'person_replacement', resolution: '768p',
        aspect_ratio: plan.ratio, duration: plan.duration, motion_start_seconds: 0, preserve_source_audio: plan.window.preserveAudio,
        ...(plan.prompt && { prompt: plan.prompt }),
      } : { model: 'base', tier: plan.tier ?? defaultVgenvTier, prompt: plan.prompt, duration: plan.duration,
        resolution: source || plan.resolution, ...(source && { upscale: '2x' }),
        aspect_ratio: plan.ratio, prompt_optimization: { mode: 'enhance' }, deoil: plan.deoil,
        ...(plan.combatEnhancement && { combat_enhancement: true, motion_speed: plan.motionSpeed }) }
      if (plan.seed != null) payload.seed = plan.seed
      if (first) payload.frame_images = [
        { ...item(first), frame_type: 'first_frame' },
        ...(last ? [{ ...item(last), frame_type: 'last_frame' }] : []),
      ]
      if (images.length) payload.reference_images = images.map(item)
      if (videos.length) payload.reference_video = videos[0]
      if (audio.length) payload.reference_audios = audio
    } else {
      const suffix = { '16:9': '横', '9:16': '竖', '1:1': '(1:1)' }[plan.ratio]
      payload = { prompt: plan.prompt, duration: plan.duration, resolution: plan.resolution + suffix }
      if (first) Object.assign(payload, { first_frame: first, last_frame: last })
      for (const [index, url] of images.entries()) payload['ref_image_' + index] = url
      for (const [index, url] of audio.entries()) payload['ref_audio_' + index] = url
      if (plan.seed != null && plan.workflow !== 'minimax_h3_lightx2v_no_pic') payload.seed = plan.seed
    }
    const body = JSON.stringify(payload)
    if (Buffer.byteLength(body) > 72 * MiB) throw inputError('参考素材合计太大，请缩小图片或缩短参考视频')
    return body
  }

  /** @param {{ route?: number, onRetry?: (attempt: number, total: number) => void }} [options] */
  async function submit(providerKey, key, plan, body, id, options = {}) {
    const result = await request(providerKey, key, providerFor(providerKey).submit + (plan.workflow || ''), body,
      providerKey === 'autodl' ? undefined : id, 'POST', options)
    if (providerKey === 'compshare') {
      const error = compshareError(result, key)
      if (error) throw Object.assign(new Error(error), { rejected: true })
    }
    const taskId = providerKey === 'vgenv' ? result?.id : providerKey === 'compshare' ? result?.task_id : result.data?.task_id
    if (!taskId) throw new Error('服务商未返回任务编号')
    return String(taskId)
  }

  async function quoteVgenv(key, body) {
    return request('vgenv', key, vgenvQuote, vgenvQuoteBody(body))
  }

  async function listVgenvVideos(key, after) {
    const params = new URLSearchParams({ limit: '100' })
    if (after) params.set('after', after)
    return request('vgenv', key, vgenvVideos + '?' + params)
  }

  async function cancelVgenv(key, taskId) {
    const path = providerFor('vgenv').query + encodeURIComponent(taskId)
    try {
      const task = await request('vgenv', key, path, undefined, undefined, 'DELETE')
      if (task.status === 'cancelled') return task.status
    } catch (error) {
      if (error.rejected && error.httpStatus !== 409) throw error
    }
    return request('vgenv', key, path).then(task => task.status, () => null)
  }

  async function waitForVideo(providerKey, readKey, taskId, onState, pollMs, isActive = () => true) {
    let queryFailures = 0
    while (isActive()) {
      let querying = false
      try {
        const key = await readKey()
        if (!isActive()) return null
        querying = true
        const result = await request(providerKey, key, providerFor(providerKey).query + encodeURIComponent(taskId))
        querying = false
        queryFailures = 0
        if (!isActive()) return null
        const task = providerKey === 'vgenv' ? result : providerKey === 'compshare' ? result.task || result : result.data
        const state = String(task?.status || '').toLowerCase()
        if (providerKey === 'vgenv' && state === 'cancelled') return { cancelled: true }
        if (['succeeded', 'success', 'completed'].includes(state)) {
          const url = providerKey === 'vgenv' ? task.output?.url : providerKey === 'compshare' ? task.content?.url
            : task.results?.find(item => (item.type === 'video' || item.file_type === 'mp4') && item.url)?.url
          if (!url || !URL.canParse(url) || new URL(url).protocol !== 'https:') {
            throw Object.assign(new Error('服务商未返回可下载的视频地址'), {terminal:true})
          }
          const response = await fetchRequest(url, { dispatcher: providerKey === 'vgenv' ? vgenvAgent : undefined, signal: timeout(120000) })
          if (!response.ok) {
            await response.body?.cancel()
            throw new Error('成片下载失败，稍后会重试')
          }
          const bytes = Buffer.from(await response.arrayBuffer())
          if (bytes.subarray(4, 8).toString() !== 'ftyp') {
            throw Object.assign(new Error('服务商返回的视频文件无效'), {terminal:true})
          }
          const usage = task.usage && Object.fromEntries(
            ['total_seconds','input_seconds','output_seconds','input_image_count'].filter(name=>Number.isFinite(task.usage[name]))
              .map(name=>[name,task.usage[name]]),
          )
          return {bytes,resolution:task.resolution,duration:task.duration,usage,
            price:task.price, consumedPoints:task.consumed_points}
        }
        if (['failed', 'failure', 'error', 'cancelled', 'canceled', 'blocked'].includes(state)) {
          const code = providerKey === 'vgenv' ? safeCode(task.error?.code) : ''
          throw Object.assign(new Error('服务商任务' + (state === 'blocked' ? '未通过审核' : '未完成') + code), { terminal: true })
        }
        onState(/queue|pending|waiting|preparing/.test(state) ? 'QUEUED' : 'RUNNING', '')
      } catch (error) {
        if (!isActive()) return null
        if (error.terminal || signal.aborted) throw error
        // Retry only the GET for this accepted job. Keep the last known state during brief resets.
        if (providerKey === 'vgenv' && querying && (networkFailure(error.cause || error)
          || [408, 500, 502, 503, 504].includes(error.httpStatus))) {
          queryFailures++
          if (queryFailures >= 3) onState(null, '正在重新连接 vgenv，任务已提交')
          const backoff = [500, 1500, 5000, 10000, 20000]
          await delay(backoff[queryFailures - 1] ?? 30000, undefined, { signal })
          continue
        }
        onState(null, networkFailure(error) ? '成片下载连接中断，稍后重试' : error.message)
        await delay(Math.max(30000,pollMs), undefined, {signal})
        continue
      }
      await delay(pollMs, undefined, { signal })
    }
    return null
  }
  return { balance, testVgenv, quoteVgenv, listVgenvVideos, framePairTiers, prepare, submit, cancelVgenv, waitForVideo, close() {
    controller.abort()
    void vgenvAgent.destroy()
    void ipv4Agent.destroy()
  } }
}

module.exports = { createCloudH3, providerFor, cloudProviderForModel, videoPlan }
