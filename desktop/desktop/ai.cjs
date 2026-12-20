
const comfyImage = require('./comfy-image.cjs')

function endpoint(base, suffix) {
  let url
  try { url = new URL(base) } catch { throw new Error('请填写有效的 AI 接口地址') }
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)))) throw new Error('接口地址需使用 HTTPS，不能包含密钥或查询参数；本机模型可使用 HTTP')
  return base.replace(/\/$/, '') + suffix
}

async function fetchWithDiagnostics(url, options, label) {
  try {
    return await fetch(url, options)
  } catch (error) {
    const code = error.cause?.code || error.cause?.errors?.find(item => item.code)?.code
    const safeCode = typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code) ? `（${code}）` : ''
    const timeout = error.name === 'TimeoutError' || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)
    throw new Error(`${label}${timeout ? '超时' : '连接失败'}${safeCode}。`, { cause: error })
  }
}

function diagnosticValue(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.\-[\]]{1,128}$/.test(value) ? value : undefined
}

async function providerRequest(url, key, { image = false, ...options } = {}, textReasoningEffort) {
  const response = await fetchWithDiagnostics(url, { ...options, headers: { ...(options.body instanceof FormData ? {} : { 'Content-Type':'application/json' }), ...(key ? { Authorization:`Bearer ${key}` } : {}), ...options.headers }, signal: options.signal || AbortSignal.timeout(180000) }, 'AI 接口')
  if (!response.ok) {
    const invalid = [400, 422].includes(response.status)
    const details = invalid && (textReasoningEffort || image) ? (await response.json().catch(() => null))?.error : null
    if (textReasoningEffort && details?.param === 'reasoning_effort') {
      throw new Error('当前文本接口不支持所选思考程度，可换一档或选择「模型默认」')
    }
    let message = `AI 服务返回 ${response.status}，请检查接口配置和服务额度`
    const providerError = image ? {
      status: response.status,
      code: diagnosticValue(details?.code),
      type: diagnosticValue(details?.type),
      param: diagnosticValue(details?.param),
      requestId: diagnosticValue(response.headers.get('x-request-id')),
    } : undefined
    if (image && invalid) {
      if (['moderation_blocked', 'content_policy_violation', 'image_content_policy_violation', 'safety_violations'].includes(providerError.code)) {
        message = '图片未通过服务商内容审核'
      } else if (providerError.param === 'size') {
        message = '当前图片模型不支持请求的尺寸'
      } else {
        message = `生图请求被服务商拒绝（${response.status}）`
      }
    }
    throw Object.assign(new Error(message), { status: response.status, providerError })
  }
  return response.json()
}
function aiClient(settings, credentials, saveMedia, localImage, usageRecorder) {
  const record = typeof usageRecorder === 'function' ? usageRecorder : () => {}
  function logUsage(kind, stage, model, started, entry = {}) {
    try {
      record({ kind, stage, model, time: new Date(started).toISOString(), durationMs: Date.now() - started, ...entry })
    } catch {}
  }
  async function imageKey(config, baseUrl) {
    const secret = await credentials(config)
    if (secret.imageApiKey) return secret.imageApiKey
    return config.baseUrl && new URL(baseUrl).origin === new URL(config.baseUrl).origin ? secret.apiKey : ''
  }

  async function chatCompletion(prompt, json, visual = false, draft, options = {}) {
    const config = draft || settings()
    const model = visual ? config.comicVisionModel || config.textModel : config.textModel
    if (!config.baseUrl || !model) throw new Error(visual ? '请先在「AI 接口」配置支持图片输入的漫画解析模型' : '请先在「AI 接口」配置文本模型')
    const defaultReasoning = model === config.textModel ? config.textReasoningEffort : ''
    let reasoningEffort = options.reasoningEffort !== undefined ? options.reasoningEffort : defaultReasoning
    // DashScope defaults GLM-5.4 to max. Keep explicit choices and other tasks unchanged.
    if (!reasoningEffort && ['storyboard', 'film'].includes(options.task) && model === 'glm-5.4' &&
        new URL(config.baseUrl).hostname === 'dashscope.aliyuncs.com') {
      reasoningEffort = 'high'
    }
    const secret = draft || await credentials(config)
    // Keep reusable instructions in a dedicated system message: providers cache
    // prompt prefixes at message boundaries, so a single user message whose tail
    // changes every turn would never hit the prompt cache.
    const system = typeof options.system === 'string' && options.system ? options.system : ''
    const body = { model, messages:[...(system ? [{ role:'system', content:system }] : []), { role:'user', content:prompt }] }
    if (json) body.response_format = { type:'json_object' }
    if (reasoningEffort) body.reasoning_effort = reasoningEffort
    const started = Date.now()
    const stage = options.stage || (visual ? '视觉分析' : '文本生成')
    try {
      const result = await providerRequest(endpoint(config.baseUrl, '/chat/completions'), secret.apiKey, {
        method:'POST',
        body:JSON.stringify(body),
        signal:draft ? AbortSignal.timeout(30000) : options.signal,
      }, reasoningEffort)
      const content = result.choices?.[0]?.message?.content
      if (typeof content !== 'string' || !content.trim()) throw new Error('文本接口未返回可用内容')
      logUsage(visual ? 'vision' : 'text', stage, result.model || model, started, { prompt, output: content, usage: result.usage || null })
      return { content, usage: result.usage || null, model }
    } catch (error) {
      logUsage(visual ? 'vision' : 'text', stage, model, started, { ok: false, error: error?.message || '文本接口请求失败' })
      throw error
    }
  }
  const chat = async (prompt, json, visual = false, draft, options = {}) => (await chatCompletion(prompt, json, visual, draft, options)).content
  const text = (prompt, json = false, options = {}) => chat(prompt, json, false, undefined, options)
  const textWithUsage = (prompt, json = false, options = {}) => chatCompletion(prompt, json, false, undefined, options)
  const vision = async (prompt, url, json = false, options = {}) => chat([
    { type: 'text', text: prompt },
    { type: 'image_url', image_url: { url: await localImage(url) } },
  ], json, true, undefined, { stage: '视觉分析', ...options })
  async function visionWithUsage(prompt, images, json = false, imageOptions, options = {}) {
    const urls = await Promise.all(images.map(image => image.dataUrl || localImage(image.url, imageOptions)))
    const content = [{ type: 'text', text: prompt }]
    for (const [index, { id, label }] of images.entries()) {
      content.push({ type: 'text', text: `图片 ${id}（${label}）` }, { type: 'image_url', image_url: { url: urls[index] } })
    }
    return chatCompletion(content, json, true, undefined, { stage: '视觉分析', ...options })
  }
  async function multimodalText(prompt, images = [], json = false, options = {}) {
    const config = settings()
    const reasoningEffort = options.reasoningEffort !== undefined
      ? options.reasoningEffort
      : (config.textReasoningEffort ? 'low' : '')
    const detail = options.detail ?? 'auto'
    const imageOptions = options.maxDimension === 0 ? {} : { maxDimension: options.maxDimension || 1280, jpegQuality: options.jpegQuality || 85 }
    const callOptions = { reasoningEffort, signal:options.signal, task:options.task, stage:options.stage }
    const resolved = []
    for (const item of images) {
      if (!item?.url && !item?.dataUrl) continue
      try {
        resolved.push({ label: item.label || 'Reference image', url: item.dataUrl || await localImage(item.url, imageOptions) })
      } catch {}
    }
    if (!resolved.length) return text(prompt, json, callOptions)
    const content = [{ type: 'text', text: prompt }]
    for (const item of resolved) {
      content.push(
        { type: 'text', text: item.label },
        { type: 'image_url', image_url: { url: item.url, ...(detail ? { detail } : {}) } },
      )
    }
    try {
      const response = await chat(content, json, true, undefined, callOptions)
      options.onImageInput?.(resolved.map(item => item.label))
      return response
    } catch (error) {
      if ([400, 422].includes(error?.status)) return text(prompt, json, callOptions)
      throw error
    }
  }
  const rawFilmMedia = require('./film-edit/provider.cjs').createFilmMedia(settings, credentials, endpoint, providerRequest)
  const filmMedia = async (prompt, parts, signal, onStart, options = {}) => {
    const started = Date.now()
    const config = settings()
    const stage = options.stage || '剪辑视听'
    const model = config.filmReviewModel || config.textModel || ''
    try {
      const result = await rawFilmMedia(prompt, parts, signal, onStart)
      logUsage('film', stage, result.model || model, started, {
        prompt, output: result.content, usage: { input_tokens: result.inputTokens },
      })
      return result
    } catch (error) {
      logUsage('film', stage, model, started, { ok: false, error: error?.message || '剪辑视听请求失败' })
      throw error
    }
  }
  filmMedia.speechBatchSize = rawFilmMedia.speechBatchSize
  const testText = draft => chat('只回复 OK', false, false, draft, { stage: '接口测试' })
  async function models({baseUrl, apiKey}) {
    const result = await providerRequest(endpoint(baseUrl, '/models'), apiKey, { signal:AbortSignal.timeout(15000) })
    if (!Array.isArray(result.data)) throw new Error('接口未返回模型列表')
    return [...new Set(result.data.map(model => model?.id).filter(id => typeof id === 'string' && id.trim()))].sort()
  }
  async function comicVision(prompt, urls, options = {}) {
    const images = await Promise.all(urls.map(localImage))
    const content = [{ type: 'text', text: prompt }]
    for (const [index, url] of images.entries()) {
      content.push({ type: 'text', text: `本批画格 ${index + 1}` }, { type: 'image_url', image_url: { url } })
    }
    return chat(content, true, true, undefined, { stage: '漫画解析', ...options })
  }
  async function translatePromptForComfy(prompt) {
    const text = String(prompt || '').trim()
    if (!text || !/[\u4e00-\u9fff]/.test(text)) return text
    const config = settings()
    if (!config.baseUrl || !config.textModel) return text
    try {
      const translated = await chat([
        { role: 'system', content: 'Translate and condense the user image prompt into concise English SDXL photorealistic prompt phrases (comma-separated visual details: subject, appearance, clothing, action, setting, lighting, composition). Output English prompt only, no explanation.' },
        { role: 'user', content: text },
      ], false, false, undefined, { stage: '提示词翻译' })
      return String(translated || '').trim() || text
    } catch {
      return text
    }
  }
  async function comicEdit(image, mask, size, options = {}) {
    const config = settings()
    const stage = options.stage || '漫画修图'
    const started = Date.now()
    if (config.imageBackend === 'comfyui') {
      const model = config.comfyImageModel || comfyImage.DEFAULT_COMFY_MODEL
      const comfyPrompt = 'clean comic panel background, seamless art, no speech bubbles, no text'
      try {
        const result = await comfyImage.generateImage({
          host: config.imageHost || comfyImage.DEFAULT_IMAGE_HOST,
          port: config.imagePort || comfyImage.DEFAULT_IMAGE_PORT,
          checkpoint: model,
          prompt: comfyPrompt,
          size,
          references: [{ bytes: image, filename: 'panel.png', mimeType: 'image/png' }],
          mask,
        })
        logUsage('image', stage, model, started, { prompt: comfyPrompt, output: '', units: 1, unit: 'image' })
        return result
      } catch (error) {
        logUsage('image', stage, model, started, { ok: false, error: error?.message || '漫画修图请求失败' })
        throw error
      }
    }
    const baseUrl = config.imageBaseUrl || config.baseUrl
    const model = config.comicEditModel || config.imageModel
    if (!baseUrl || !model) throw new Error('请先在「AI 接口」配置支持遮罩编辑的漫画修图模型')
    const apiKey = await imageKey(config, baseUrl)
    const body = new FormData()
    body.set('model', model)
    body.set('image', new Blob([image], { type: 'image/png' }), 'panel.png')
    body.set('mask', new Blob([mask], { type: 'image/png' }), 'mask.png')
    body.set('size', size)
    const editPrompt = '只在透明遮罩区移除漫画对白气泡、文字、描边和尾巴，补全被遮住的线条、人物轮廓或背景。延续原漫画的线条、上色和光影，保持原图的构图、镜头和人物表情。保持未遮罩区域原样。'
    body.set('prompt', editPrompt)
    try {
      const result = await providerRequest(endpoint(baseUrl, '/images/edits'), apiKey, { method: 'POST', body, image: true })
      const item = result.data?.[0]
      let output
      if (item?.b64_json) {
        if (item.b64_json.length > 32 * 1024 * 1024) throw new Error('漫画修图结果过大')
        output = Buffer.from(item.b64_json, 'base64')
      } else if (item?.url) {
        const fetched = await fetchMedia(item.url, 24 * 1024 * 1024)
        if (fetched.type.startsWith('image/')) output = fetched.bytes
      }
      if (!output) throw new Error('漫画修图接口未返回图片')
      logUsage('image', stage, model, started, { prompt: editPrompt, output: '', usage: result.usage || null, units: 1, unit: 'image' })
      return output
    } catch (error) {
      logUsage('image', stage, model, started, { ok: false, error: error?.message || '漫画修图请求失败' })
      throw error
    }
  }
  async function image(prompt, { size = '1024x1024', reference = undefined, references = reference ? [reference] : [], persist = saveMedia, stage = '图像生成' } = {}) {
    const config = settings()
    const started = Date.now()
    if (config.imageBackend === 'comfyui') {
      const model = config.comfyImageModel || comfyImage.DEFAULT_COMFY_MODEL
      try {
        const comfyPrompt = await translatePromptForComfy(prompt)
        const bytes = await comfyImage.generateImage({
          host: config.imageHost || comfyImage.DEFAULT_IMAGE_HOST,
          port: config.imagePort || comfyImage.DEFAULT_IMAGE_PORT,
          checkpoint: model,
          prompt: comfyPrompt,
          size,
          references,
        })
        const saved = await persist(bytes, '.png', 'image/png')
        logUsage('image', stage, model, started, { prompt: comfyPrompt, output: '', units: 1, unit: 'image' })
        return saved
      } catch (error) {
        logUsage('image', stage, model, started, { ok: false, error: error?.message || '图像生成请求失败' })
        throw error
      }
    }
    const baseUrl = config.imageBaseUrl || config.baseUrl
    if (!baseUrl || !config.imageModel) throw new Error('请先在「AI 接口」配置图像模型，或直接上传本机图片')
    const apiKey = await imageKey(config, baseUrl)
    const payload = { model:config.imageModel,prompt,n:1,size }
    let body = JSON.stringify(payload)
    if (references.length) {
      body = new FormData()
      for (const [field,value] of Object.entries(payload)) body.set(field,String(value))
      const field = references.length > 1 ? 'image[]' : 'image'
      for (const input of references) body.append(field, new Blob([input.bytes], { type: input.mimeType }), input.filename)
    }
    const route = references.length ? '/images/edits' : '/images/generations'
    try {
      const result = await providerRequest(endpoint(baseUrl, route), apiKey, {
        method: 'POST', body, image: true,
        signal: references.length > 1 ? AbortSignal.timeout(5 * 60_000) : undefined,
      })
      const item = result.data?.[0]
      let saved
      if (item?.b64_json) saved = await persist(Buffer.from(item.b64_json,'base64'), '.png', 'image/png')
      else if (item?.url) saved = await download(item.url, persist)
      else throw new Error('图像接口未返回图片')
      logUsage('image', stage, config.imageModel, started, { prompt, output: '', usage: result.usage || null, units: 1, unit: 'image' })
      return saved
    } catch (error) {
      logUsage('image', stage, config.imageModel, started, { ok: false, error: error?.message || '图像生成请求失败' })
      throw error
    }
  }
  async function fetchMedia(url, limit) {
    if (!/^https:\/\//.test(url)) throw new Error('生成结果需要有效的 HTTPS 下载地址')
    const response = await fetchWithDiagnostics(url, {signal:AbortSignal.timeout(180000)}, '生成结果下载')
    if (!response.ok) throw new Error('生成结果下载失败，请在生成记录中重试下载')
    const type = response.headers.get('content-type')?.split(';')[0] || 'application/octet-stream'
    if (Number(response.headers.get('content-length')) > limit) throw new Error('生成结果超过下载大小限制')
    const chunks = []; let size = 0
    for await (const chunk of response.body) { size += chunk.length; if (size > limit) throw new Error('生成结果超过下载大小限制'); chunks.push(chunk) }
    return { bytes: Buffer.concat(chunks), type }
  }
  async function download(url, persist = saveMedia) {
    const { bytes, type } = await fetchMedia(url, 512 * 1024 * 1024)
    return persist(bytes, type.startsWith('video/') ? '.mp4' : type.includes('jpeg') ? '.jpg' : '.png', type)
  }
  // This is the Ark content-generation tasks protocol, not an invented common video API.
  async function video(prompt, payload, onTask, options = {}) {
    const config = settings(), secret = await credentials()
    if (!config.videoBaseUrl || !config.videoModel) throw new Error('请先在「AI 接口」配置方舟视频模型')
    const started = Date.now()
    const stage = options.stage || '视频生成'
    try {
      const content = [{type:'text',text:prompt}]
      for (const input of payload.referenceImageUrls || []) {
        const source=typeof input==='string'?{url:input}:input
        let url=source.url
        if(url.startsWith('/media/'))url=await localImage(url)
        if (!/^(https:\/\/|asset:\/\/|data:image\/(png|jpeg|webp);base64,)/.test(url)) throw new Error('参考图片地址无效')
        content.push({type:'image_url',image_url:{url},...(source.role?{role:source.role}:{})})
      }
      const base = endpoint(config.videoBaseUrl, '/contents/generations/tasks')
      const task = await providerRequest(base, secret.videoApiKey, { method:'POST', body:JSON.stringify({ model:config.videoModel,content,duration:Number(payload.durationSeconds)||5,ratio:payload.aspectRatio||'16:9',resolution:payload.resolution||'720p',watermark:false }) })
      if (!task.id) throw new Error('视频接口未返回任务编号')
      onTask(task.id)
      for (let attempt = 0; attempt < 240; attempt++) {
        await new Promise(resolve => setTimeout(resolve,5000))
        const state = await providerRequest(base+'/'+encodeURIComponent(task.id), secret.videoApiKey)
        if (state.status === 'failed' || state.status === 'cancelled') throw new Error('视频生成失败，请查看服务商任务 '+task.id)
        if (state.status === 'succeeded') {
          const media = await download(state.content?.video_url)
          logUsage('video', stage, state.model || config.videoModel, started, { prompt, output: '', usage: state.usage || task.usage || null, units: Number(payload.durationSeconds) || 5, unit: 'second' })
          return { ...media, provider_task_id:task.id }
        }
      }
      throw new Error('视频任务仍在服务商处理，请使用任务编号 '+task.id+' 查询；没有重复提交任务')
    } catch (error) {
      logUsage('video', stage, config.videoModel, started, { ok: false, error: error?.message || '视频生成请求失败' })
      throw error
    }
  }
  return {text,textWithUsage,vision,visionWithUsage,multimodalText,filmMedia,testText,models,image,video,download,comicVision,comicEdit}
}
module.exports = { aiClient, endpoint }
