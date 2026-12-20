const DEFAULT_MINIMAX_BASE_URL = 'https://api.minimaxi.com'
const MiB = 1024 * 1024
const mimeByExt = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
}
const sizeLimits = { image: 10, video: 30, audio: 10 }

function normalizeBaseUrl(raw) {
  const input = String(raw || '').trim() || DEFAULT_MINIMAX_BASE_URL
  let parsed
  try { parsed = new URL(input) } catch { throw Object.assign(new Error('请填写有效的 MiniMax 接口地址'), { status: 422 }) }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw Object.assign(new Error('MiniMax 接口地址需使用 HTTPS，不能包含密钥或查询参数'), { status: 422 })
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\/v2$/i, '')
  return parsed.origin + cleanPath
}

function apiErrorMessage(body, fallback) {
  const code = body?.base_resp?.status_code
  const msg = body?.base_resp?.status_msg || body?.error?.message || body?.task?.error?.message || body?.message || ''
  if (msg) return `MiniMax H3-Context-IR 错误${code ? ` (${code})` : ''}：${msg}`
  return fallback
}

function createMinimaxContextIr(readAsset, { fetchImpl = fetch, pollIntervalMs = 1500, maxAttempts = 90 } = {}) {
  async function requestJson(url, apiKey, options = {}) {
    let response
    try {
      response = await fetchImpl(url, {
        ...options,
        headers: {
          Accept: 'application/json',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          Authorization: `Bearer ${apiKey}`,
          ...options.headers,
        },
        signal: options.signal || AbortSignal.timeout(60000),
      })
    } catch (error) {
      throw new Error(`连接 MiniMax 接口失败：${error.message || '网络异常'}`, { cause: error })
    }
    const body = await response.json().catch(() => null)
    if (!response.ok) {
      const hint = [401, 403].includes(response.status) ? '，请检查 MiniMax API Key 及账户权限' : ''
      throw Object.assign(
        new Error(apiErrorMessage(body, `MiniMax 接口返回 HTTP ${response.status}${hint}`)),
        { status: response.status >= 400 && response.status < 500 ? 422 : 502 },
      )
    }
    if (body?.base_resp && typeof body.base_resp.status_code === 'number' && body.base_resp.status_code !== 0) {
      throw Object.assign(new Error(apiErrorMessage(body, 'MiniMax 接口拒绝了本次请求')), { status: 422 })
    }
    return body
  }

  async function encodeAsset(url, kind) {
    if (kind === 'audio' && /^https:\/\/[^\s]+$/i.test(url)) return url
    const { extension, bytes } = await readAsset(url, kind, (sizeLimits[kind] || 10) * MiB)
    const mime = mimeByExt[String(extension || '').toLowerCase()]
    if (!mime) throw Object.assign(new Error('参考素材格式不受 MiniMax 接口支持'), { status: 422 })
    return `data:${mime};base64,${bytes.toString('base64')}`
  }

  async function compile({
    baseUrl,
    apiKey,
    prompt,
    references = [],
    firstFrame = null,
    lastFrame = null,
    ratio = '16:9',
    duration = 5,
    style = null,
    onUsage = null,
  }) {
    if (!apiKey || !String(apiKey).trim()) {
      throw Object.assign(new Error('请先在「AI 接口」保存 MiniMax API Key'), { status: 422 })
    }
    const root = normalizeBaseUrl(baseUrl)
    const textParts = [String(prompt || '').trim()]
    if (style?.name) textParts.push(`画风：${style.name}${style.description ? `（${style.description}）` : ''}`)
    const inputText = textParts.filter(Boolean).join('\n')
    const content = [{ type: 'text', text: inputText }]
    const item = (kind, url, role) => ({ type: `${kind}_url`, [`${kind}_url`]: { url }, role })

    if (firstFrame) {
      content.push(item('image', await encodeAsset(firstFrame, 'image'), 'first_frame'))
      if (lastFrame) content.push(item('image', await encodeAsset(lastFrame, 'image'), 'last_frame'))
    } else {
      for (const ref of references) {
        if (!ref?.url) continue
        if (ref.kind === 'image') content.push(item('image', await encodeAsset(ref.url, 'image'), 'reference_image'))
        else if (ref.kind === 'video') content.push(item('video', await encodeAsset(ref.url, 'video'), 'reference_video'))
        else if (ref.kind === 'audio') content.push(item('audio', await encodeAsset(ref.url, 'audio'), 'reference_audio'))
      }
    }

    const payload = {
      model: 'MiniMax-H3',
      content,
      ratio: String(ratio || '16:9'),
      duration: Number(duration) || 5,
    }
    const created = await requestJson(`${root}/v2/h3_context_ir`, apiKey.trim(), {
      method: 'POST',
      body: JSON.stringify(payload),
    })
    const taskId = created?.task_id || created?.task?.id
    if (!taskId) throw new Error('MiniMax H3-Context-IR 未返回任务编号')

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (attempt > 0) await new Promise(resolve => setTimeout(resolve, pollIntervalMs))
      const queried = await requestJson(`${root}/v2/query/video_generation/${encodeURIComponent(String(taskId))}`, apiKey.trim(), {
        method: 'GET',
      })
      const task = queried?.task || queried
      const status = String(task?.status || '').toLowerCase()
      if (status === 'succeeded' || status === 'success') {
        const resultPrompt = typeof task?.content?.prompt === 'string' ? task.content.prompt.trim() : ''
        if (!resultPrompt) throw new Error('MiniMax H3-Context-IR 任务完成但未返回提示词')
        onUsage?.({ model: payload.model, prompt: inputText, output: resultPrompt, usage: task?.usage || queried?.usage || created?.usage || null })
        return resultPrompt
      }
      if (status === 'failed' || status === 'cancelled' || status === 'fail') {
        throw new Error(apiErrorMessage(queried, 'MiniMax H3-Context-IR 优化失败'))
      }
    }
    throw new Error('MiniMax H3-Context-IR 处理超时，请稍后重试')
  }

  return { compile, normalizeBaseUrl, DEFAULT_MINIMAX_BASE_URL }
}

module.exports = { createMinimaxContextIr, normalizeBaseUrl, DEFAULT_MINIMAX_BASE_URL }
