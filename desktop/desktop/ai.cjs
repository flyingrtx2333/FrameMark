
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
function aiClient(settings, credentials, saveMedia, localImage) {
  async function chatCompletion(prompt, json, visual = false, draft, options = {}) {
    const config = draft || settings()
    const model = visual ? config.comicVisionModel || config.textModel : config.textModel
    if (!config.baseUrl || !model) throw new Error(visual ? '请先在「AI 接口」配置支持图片输入的漫画解析模型' : '请先在「AI 接口」配置文本模型')
    const defaultReasoning = model === config.textModel ? config.textReasoningEffort : ''
    const reasoningEffort = options.reasoningEffort !== undefined ? options.reasoningEffort : defaultReasoning
    const secret = draft || await credentials()
    const body = { model, messages:[{role:'user',content:prompt}] }
    if (json) body.response_format = { type:'json_object' }
    if (reasoningEffort) body.reasoning_effort = reasoningEffort
    const result = await providerRequest(endpoint(config.baseUrl, '/chat/completions'), secret.apiKey, {
      method:'POST',
      body:JSON.stringify(body),
      signal:draft ? AbortSignal.timeout(30000) : options.signal,
    }, reasoningEffort)
    const content = result.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) throw new Error('文本接口未返回可用内容')
    return { content, usage: result.usage || null, model }
  }
  const chat = async (prompt, json, visual = false, draft, options = {}) => (await chatCompletion(prompt, json, visual, draft, options)).content
  const text = (prompt, json = false, options = {}) => chat(prompt, json, false, undefined, options)
  const textWithUsage = (prompt, json = false) => chatCompletion(prompt, json)
  const vision = async (prompt, url, json = false) => chat([
    { type: 'text', text: prompt },
    { type: 'image_url', image_url: { url: await localImage(url) } },
  ], json, true)
  async function visionWithUsage(prompt, images, json = false, imageOptions) {
    const urls = await Promise.all(images.map(image => image.dataUrl || localImage(image.url, imageOptions)))
    const content = [{ type: 'text', text: prompt }]
    for (const [index, { id, label }] of images.entries()) {
      content.push({ type: 'text', text: `图片 ${id}（${label}）` }, { type: 'image_url', image_url: { url: urls[index] } })
    }
    return chatCompletion(content, json, true)
  }
  async function multimodalText(prompt, images = [], json = false, options = {}) {
    const config = settings()
    const reasoningEffort = options.reasoningEffort !== undefined
      ? options.reasoningEffort
      : (config.textReasoningEffort ? 'low' : '')
    const detail = options.detail ?? 'auto'
    const imageOptions = options.maxDimension === 0 ? {} : { maxDimension: options.maxDimension || 1280, jpegQuality: options.jpegQuality || 85 }
    const callOptions = { reasoningEffort, signal:options.signal }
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
  const filmMedia = require('./film-edit/provider.cjs').createFilmMedia(settings, credentials, endpoint, providerRequest)
  const testText = draft => chat('只回复 OK', false, false, draft)
  async function models({baseUrl, apiKey}) {
    const result = await providerRequest(endpoint(baseUrl, '/models'), apiKey, { signal:AbortSignal.timeout(15000) })
    if (!Array.isArray(result.data)) throw new Error('接口未返回模型列表')
    return [...new Set(result.data.map(model => model?.id).filter(id => typeof id === 'string' && id.trim()))].sort()
  }
  async function comicVision(prompt, urls) {
    const images = await Promise.all(urls.map(localImage))
    const content = [{ type: 'text', text: prompt }]
    for (const [index, url] of images.entries()) {
      content.push({ type: 'text', text: `本批画格 ${index + 1}` }, { type: 'image_url', image_url: { url } })
    }
    return chat(content, true, true)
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
      ], false, false)
      return String(translated || '').trim() || text
    } catch {
      return text
    }
  }
  async function comicEdit(image, mask, size) {
    const config = settings()
    if (config.imageBackend === 'comfyui') {
      return comfyImage.generateImage({
        host: config.imageHost || comfyImage.DEFAULT_IMAGE_HOST,
        port: config.imagePort || comfyImage.DEFAULT_IMAGE_PORT,
        checkpoint: config.comfyImageModel || comfyImage.DEFAULT_COMFY_MODEL,
        prompt: 'clean comic panel background, seamless art, no speech bubbles, no text',
        size,
        references: [{ bytes: image, filename: 'panel.png', mimeType: 'image/png' }],
        mask,
      })
    }
    const baseUrl = config.imageBaseUrl || config.baseUrl
    const model = config.comicEditModel || config.imageModel
    if (!baseUrl || !model) throw new Error('请先在「AI 接口」配置支持遮罩编辑的漫画修图模型')
    const secret = await credentials()
    const apiKey = secret.imageApiKey || secret.apiKey
    const body = new FormData()
    body.set('model', model)
    body.set('image', new Blob([image], { type: 'image/png' }), 'panel.png')
    body.set('mask', new Blob([mask], { type: 'image/png' }), 'mask.png')
    body.set('size', size)
    body.set('prompt', '只在透明遮罩区移除漫画对白气泡、文字、描边和尾巴，补全被遮住的线条、人物轮廓或背景。延续原漫画的线条、上色和光影，保持原图的构图、镜头和人物表情。保持未遮罩区域原样。')
    const result = await providerRequest(endpoint(baseUrl, '/images/edits'), apiKey, { method: 'POST', body, image: true })
    const item = result.data?.[0]
    if (item?.b64_json) {
      if (item.b64_json.length > 32 * 1024 * 1024) throw new Error('漫画修图结果过大')
      return Buffer.from(item.b64_json, 'base64')
    }
    if (item?.url) {
      const output = await fetchMedia(item.url, 24 * 1024 * 1024)
      if (output.type.startsWith('image/')) return output.bytes
    }
    throw new Error('漫画修图接口未返回图片')
  }
  async function image(prompt, { size = '1024x1024', reference = undefined, references = reference ? [reference] : [], persist = saveMedia } = {}) {
    const config = settings()
    if (config.imageBackend === 'comfyui') {
      const comfyPrompt = await translatePromptForComfy(prompt)
      const bytes = await comfyImage.generateImage({
        host: config.imageHost || comfyImage.DEFAULT_IMAGE_HOST,
        port: config.imagePort || comfyImage.DEFAULT_IMAGE_PORT,
        checkpoint: config.comfyImageModel || comfyImage.DEFAULT_COMFY_MODEL,
        prompt: comfyPrompt,
        size,
        references,
      })
      return persist(bytes, '.png', 'image/png')
    }
    const baseUrl = config.imageBaseUrl || config.baseUrl
    if (!baseUrl || !config.imageModel) throw new Error('请先在「AI 接口」配置图像模型，或直接上传本机图片')
    const secret = await credentials()
    const apiKey = secret.imageApiKey || secret.apiKey
    const payload = { model:config.imageModel,prompt,n:1,size }
    let body = JSON.stringify(payload)
    if (references.length) {
      body = new FormData()
      for (const [field,value] of Object.entries(payload)) body.set(field,String(value))
      const field = references.length > 1 ? 'image[]' : 'image'
      for (const input of references) body.append(field, new Blob([input.bytes], { type: input.mimeType }), input.filename)
    }
    const route = references.length ? '/images/edits' : '/images/generations'
    const result = await providerRequest(endpoint(baseUrl, route), apiKey, {
      method: 'POST', body, image: true,
      signal: references.length > 1 ? AbortSignal.timeout(5 * 60_000) : undefined,
    })
    const item = result.data?.[0]
    if (item?.b64_json) return persist(Buffer.from(item.b64_json,'base64'), '.png', 'image/png')
    if (item?.url) return download(item.url, persist)
    throw new Error('图像接口未返回图片')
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
  async function video(prompt, payload, onTask) {
    const config = settings(), secret = await credentials()
    if (!config.videoBaseUrl || !config.videoModel) throw new Error('请先在「AI 接口」配置方舟视频模型')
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
      if (state.status === 'succeeded') { const media = await download(state.content?.video_url); return { ...media, provider_task_id:task.id } }
    }
    throw new Error('视频任务仍在服务商处理，请使用任务编号 '+task.id+' 查询；没有重复提交任务')
  }
  return {text,textWithUsage,vision,visionWithUsage,multimodalText,filmMedia,testText,models,image,video,download,comicVision,comicEdit}
}
module.exports = { aiClient, endpoint }
