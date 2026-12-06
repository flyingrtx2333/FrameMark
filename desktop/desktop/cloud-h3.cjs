const { setTimeout: delay } = require('node:timers/promises')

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
}

const mime = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
}
const limits = { image: 30, video: 50, audio: 15 }
const MiB = 1024 * 1024
const inputError = message => Object.assign(new Error(message), { status: 422 })
const providerFor = key => Object.hasOwn(specs, key) ? specs[key] : undefined
const cloudProviderForModel = name => Object.values(specs).find(provider => provider.model.model_name === name)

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

function videoPlan(providerKey, { prompt, resolution, duration, ratio, images, videos, audio, first, last, seed, generateAudio }) {
  const { model } = providerFor(providerKey)
  if (!model.resolutions.includes(resolution) || !model.duration_seconds.includes(duration) || !model.aspect_ratios.includes(ratio)) {
    throw inputError('所选云模型不支持当前清晰度、时长或画幅')
  }
  const compshare = providerKey === 'compshare'
  if (prompt.length > (compshare ? 7000 : 10000)) throw inputError('视频提示词超出服务商长度限制')
  if (images.length > 9 || videos.length > 3 || audio.length > 3 || images.length + videos.length + audio.length > 12) {
    throw inputError('参考素材数量超出服务商限制')
  }
  if (last && !first) throw inputError('设置尾帧前请先选择首帧')
  if (first && (images.length || videos.length || audio.length)) throw inputError('首尾帧模式与普通参考素材不能混用')
  if (first && first === last) throw inputError('首帧和尾帧请选择不同的图片')
  if (audio.length && !images.length && !videos.length) throw inputError('请为参考音频配一张参考图')
  if (!compshare) {
    if (videos.length) throw inputError('当前 AutoDL 工作流不支持参考视频')
    if (first && !last) throw inputError('AutoDL 首尾帧模式需要两张图片')
    if (audio.length && (duration > 10 || ratio === '1:1')) throw inputError('AutoDL 音频驱动支持横屏或竖屏，最长 10 秒')
    if (seed != null && (!Number.isSafeInteger(seed) || seed < 1 || seed > 999999999999999)) throw inputError('AutoDL 随机种子超出支持范围')
  }
  let workflow
  if (!compshare) {
    if (first) workflow = 'minimax_h3_lightx2v'
    else if (audio.length) workflow = 'minimax_h3_image_audio_to_video_v2'
    else if (images.length) workflow = duration > 10 ? 'minimax_h3_lightx2v_v5_15s' : 'minimax_h3_lightx2v_v5'
    else workflow = 'minimax_h3_lightx2v_no_pic'
  }
  return { prompt, resolution, duration, ratio, images, videos, audio, first, last, seed, generateAudio, workflow }
}

function createCloudH3(fetchRequest, readAsset) {
  const controller = new AbortController()
  const signal = controller.signal
  const timeout = ms => AbortSignal.any([signal, AbortSignal.timeout(ms)])
  async function request(providerKey, key, pathname, payload, idempotencyKey) {
    const provider = providerFor(providerKey)
    const headers = { Authorization: providerKey === 'compshare' ? 'Bearer ' + key : key, Accept: 'application/json' }
    if (payload) headers['Content-Type'] = 'application/json'
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
    const response = await fetchRequest(provider.origin + pathname, {
      method: payload ? 'POST' : 'GET', headers, body: payload, redirect: 'error', signal: timeout(60000),
    })
    if (!response.ok) {
      const detail = providerKey === 'compshare' && idempotencyKey
        ? compshareError(await response.json().catch(() => null), key) : null
      if (!response.bodyUsed) await response.body?.cancel()
      const reason = [401,403].includes(response.status) ? '，请检查接口密钥及账户权限' : ''
      const error = new Error(detail || `${provider.model.display_name} 接口返回 HTTP ${response.status}${reason}`)
      error.rejected = response.status >= 400 && response.status < 500 && response.status !== 408
      throw error
    }
    const result = await response.json().catch(() => { throw new Error('服务商返回了无法读取的响应') })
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

  async function prepare(providerKey, plan) {
    let encodedBytes = 0
    async function media(url, kind) {
      if (kind === 'audio' && /^https:\/\/[^\s]+$/i.test(url)) {
        const source = new URL(url)
        if (source.username || source.password) throw inputError('参考音频地址不能包含登录凭据')
        return source.href
      }
      const { extension, bytes } = await readAsset(url, kind, limits[kind] * MiB)
      if (!mime[extension]) throw inputError('云模型参考素材格式不受支持')
      encodedBytes += Math.ceil(bytes.length / 3) * 4
      if (encodedBytes > 72 * MiB) throw inputError('参考素材合计太大，请缩小图片或缩短参考视频')
      return 'data:' + mime[extension] + ';base64,' + bytes.toString('base64')
    }
    const images = [], videos = [], audio = []
    for (const url of plan.images) images.push(await media(url, 'image'))
    for (const url of plan.videos) videos.push(await media(url, 'video'))
    for (const url of plan.audio) audio.push(await media(url, 'audio'))
    const first = plan.first ? await media(plan.first, 'image') : null
    const last = plan.last ? await media(plan.last, 'image') : null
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

  async function submit(providerKey, key, plan, body, id) {
    const result = await request(providerKey, key, providerFor(providerKey).submit + (plan.workflow || ''), body,
      providerKey === 'compshare' ? id : undefined)
    if (providerKey === 'compshare') {
      const error = compshareError(result, key)
      if (error) throw Object.assign(new Error(error), { rejected: true })
    }
    const taskId = providerKey === 'compshare' ? result?.task_id : result.data?.task_id
    if (!taskId) throw new Error('服务商未返回任务编号')
    return String(taskId)
  }

  async function waitForVideo(providerKey, readKey, taskId, onState, pollMs) {
    for (;;) {
      try {
        const result = await request(providerKey, await readKey(), providerFor(providerKey).query + encodeURIComponent(taskId))
        const task = providerKey === 'compshare' ? result.task || result : result.data
        const state = String(task?.status || '').toLowerCase()
        if (['succeeded', 'success', 'completed'].includes(state)) {
          const url = providerKey === 'compshare' ? task.content?.url
            : task.results?.find(item => (item.type === 'video' || item.file_type === 'mp4') && item.url)?.url
          if (!url || !URL.canParse(url) || new URL(url).protocol !== 'https:') {
            throw Object.assign(new Error('服务商未返回可下载的视频地址'), {terminal:true})
          }
          const response = await fetchRequest(url, { signal: timeout(120000) })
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
          return {bytes,resolution:task.resolution,duration:task.duration,usage}
        }
        if (['failed', 'failure', 'error', 'cancelled', 'canceled', 'blocked'].includes(state)) {
          throw Object.assign(new Error('服务商任务' + (state === 'blocked' ? '未通过审核' : '未完成')), { terminal: true })
        }
        onState(/queue|pending|waiting/.test(state) ? 'QUEUED' : 'RUNNING', '')
      } catch (error) {
        if (error.terminal || signal.aborted) throw error
        onState(null, error.message)
        await delay(Math.max(30000,pollMs), undefined, {signal})
        continue
      }
      await delay(pollMs, undefined, { signal })
    }
  }
  return { balance, prepare, submit, waitForVideo, close: () => controller.abort() }
}

module.exports = { createCloudH3, providerFor, cloudProviderForModel, videoPlan }
