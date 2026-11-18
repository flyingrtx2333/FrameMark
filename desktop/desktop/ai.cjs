
function endpoint(base, suffix) {
  let url
  try { url = new URL(base) } catch { throw new Error('请填写有效的 AI 接口地址') }
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)))) throw new Error('接口地址需使用 HTTPS，不能包含密钥或查询参数；本机模型可使用 HTTP')
  return base.replace(/\/$/, '') + suffix
}
async function providerRequest(url, key, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...(options.body instanceof FormData ? {} : { 'Content-Type':'application/json' }), ...(key ? { Authorization:`Bearer ${key}` } : {}), ...options.headers }, signal: options.signal || AbortSignal.timeout(180000) })
  if (!response.ok) throw new Error(`AI 服务返回 ${response.status}，请检查接口配置和服务额度`)
  return response.json()
}
function aiClient(settings, credentials, saveMedia, localImage) {
  async function text(prompt, json = false) {
    const config = settings()
    if (!config.baseUrl || !config.textModel) throw new Error('请先在「AI 接口」配置文本模型')
    const secret = await credentials()
    const result = await providerRequest(endpoint(config.baseUrl, '/chat/completions'), secret.apiKey, { method:'POST', body:JSON.stringify({ model:config.textModel, messages:[{role:'user',content:prompt}], ...(json ? {response_format:{type:'json_object'}} : {}) }) })
    const content = result.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) throw new Error('文本接口未返回可用内容')
    return content
  }
  async function image(prompt) {
    const config = settings()
    if (!config.baseUrl || !config.imageModel) throw new Error('请先在「AI 接口」配置图像模型，或直接上传本机图片')
    const secret = await credentials()
    const result = await providerRequest(endpoint(config.baseUrl, '/images/generations'), secret.apiKey, { method:'POST', body:JSON.stringify({ model:config.imageModel,prompt,n:1,size:'1024x1024' }) })
    const item = result.data?.[0]
    if (item?.b64_json) return saveMedia(Buffer.from(item.b64_json,'base64'), '.png', 'image/png')
    if (item?.url) return download(item.url)
    throw new Error('图像接口未返回图片')
  }
  async function download(url) {
    if (!/^https:\/\//.test(url)) throw new Error('生成结果需要有效的 HTTPS 下载地址')
    const response = await fetch(url, {signal:AbortSignal.timeout(180000)})
    if (!response.ok) throw new Error('生成结果下载失败，请在生成记录中重试下载')
    const type = response.headers.get('content-type')?.split(';')[0] || 'application/octet-stream'
    const limit = 512 * 1024 * 1024
    if (Number(response.headers.get('content-length')) > limit) throw new Error('生成结果超过 512MB，请在服务商控制台下载')
    const chunks = []; let size = 0
    for await (const chunk of response.body) { size += chunk.length; if (size > limit) throw new Error('生成结果超过 512MB'); chunks.push(chunk) }
    return saveMedia(Buffer.concat(chunks), type.startsWith('video/') ? '.mp4' : type.includes('jpeg') ? '.jpg' : '.png', type)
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
  return {text,image,video,download}
}
module.exports = { aiClient, endpoint }
