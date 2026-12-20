// Built-in reference pricing for common AI providers and models (updated 2026-12-20).
// Prices are approximate list prices in each provider's native currency per 1M tokens
// (or per image / per second for media models). USD prices convert to CNY at USD_TO_CNY.
const PRICING_UPDATED_AT = '2026-12-20'
const USD_TO_CNY = 7.2

const PROVIDERS = [
  {
    id: 'openai', name: 'OpenAI', currency: 'USD',
    models: [
      { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', input: 8, cached: 0.4, output: 40, aliases: ['gpt-6-3-astra'] },
      { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', input: 8, cached: 0.4, output: 40, aliases: ['gpt-6-2-astra'] },
      { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', input: 1, cached: 0.05, output: 5 },
      { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', input: 5, cached: 0.5, output: 30 },
      { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', input: 2.5, cached: 0.25, output: 15 },
      { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', input: 1, cached: 0.1, output: 6 },
      { id: 'gpt-5.4', name: 'GPT-5.4', input: 2.5, cached: 0.25, output: 15 },
      { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini', input: 0.75, cached: 0.075, output: 4.5 },
      { id: 'gpt-5.4-nano', name: 'GPT-5.4 nano', input: 0.2, cached: 0.02, output: 1.25 },
      { id: 'gpt-5.4-pro', name: 'GPT-5.4 Pro', input: 30, cached: 3, output: 180 },
      { id: 'gpt-5.2', name: 'GPT-5.2', input: 1.75, cached: 0.175, output: 14 },
      { id: 'gpt-5', name: 'GPT-5', input: 1.25, cached: 0.125, output: 10, aliases: ['gpt-5-2025-08-07'] },
      { id: 'gpt-5-mini', name: 'GPT-5 mini', input: 0.25, cached: 0.025, output: 2 },
      { id: 'gpt-4o', name: 'GPT-4o', input: 2.5, cached: 1.25, output: 10 },
      { id: 'gpt-4o-mini', name: 'GPT-4o mini', input: 0.15, cached: 0.075, output: 0.6 },
      { id: 'gpt-image-1', name: 'GPT Image 1', image: 0.04, note: '1024×1024 中等质量参考价' },
    ],
  },
  {
    id: 'anthropic', name: 'Anthropic', currency: 'USD',
    models: [
      { id: 'claude-fable-5.2', name: 'Claude Fable 5.2', input: 8, cached: 0.2, output: 40, aliases: ['claude-fable-5-2'], note: '缓存写入按官方分档另计' },
      { id: 'claude-opus-5', name: 'Claude Opus 5', input: 5, cached: 0.5, output: 25 },
      { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', input: 3, cached: 0.3, output: 15, aliases: ['claude-sonnet-5.5'] },
      { id: 'claude-opus-4.6', name: 'Claude Opus 4.6', input: 5, cached: 0.5, output: 25, aliases: ['claude-opus-4-6', 'claude-opus-4.5', 'claude-opus-4-5'] },
      { id: 'claude-sonnet-4.6', name: 'Claude Sonnet 4.6', input: 3, cached: 0.3, output: 15, aliases: ['claude-sonnet-4-6', 'claude-sonnet-4.5', 'claude-sonnet-4-5'] },
      { id: 'claude-haiku-4.5', name: 'Claude Haiku 4.5', input: 1, cached: 0.1, output: 5, aliases: ['claude-haiku-4-5'] },
    ],
  },
  {
    id: 'google', name: 'Google', currency: 'USD',
    models: [
      { id: 'gemini-3-pro', name: 'Gemini 3 Pro', input: 2, cached: 0.2, output: 12, aliases: ['gemini-3.1-pro'] },
      { id: 'gemini-3-flash', name: 'Gemini 3 Flash', input: 0.5, cached: 0.05, output: 3, aliases: ['gemini-3.7-flash', 'gemini-3.6-flash'] },
      { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash-Lite', input: 0.25, cached: 0.025, output: 1.5, aliases: ['gemini-3.5-flash-lite'] },
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', input: 1.25, cached: 0.31, output: 10 },
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', input: 0.3, cached: 0.03, output: 2.5 },
    ],
  },
  {
    id: 'deepseek', name: 'DeepSeek', currency: 'CNY',
    models: [
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', input: 4.5, cached: 0.15, output: 13.5, note: '闲时价，忙时约为 2 倍' },
      { id: 'deepseek-flash', name: 'DeepSeek V4 Flash', input: 1, cached: 0.02, output: 4, aliases: ['deepseek-v4-flash', 'deepseek-v4.1-flash'], note: '闲时价，忙时约为 2 倍' },
      { id: 'deepseek-chat', name: 'DeepSeek Chat', input: 2, cached: 0.2, output: 3, aliases: ['deepseek-v3.2'] },
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', input: 4, cached: 1, output: 16 },
    ],
  },
  {
    id: 'alibaba', name: '阿里云百炼', currency: 'CNY',
    models: [
      { id: 'qwen3.7-max', name: 'Qwen3.7 Max', input: 12, cached: 1.2, output: 36 },
      { id: 'qwen3.7-plus', name: 'Qwen3.7 Plus', input: 2.4, cached: 0.24, output: 9.6 },
      { id: 'qwen3-max', name: 'Qwen3 Max', input: 2.5, cached: 0.25, output: 10, note: '0–32K 档位参考价，长上下文分档计价' },
      { id: 'qwen-plus', name: 'Qwen Plus', input: 0.8, cached: 0.08, output: 2 },
      { id: 'qwen3-vl-plus', name: 'Qwen3-VL Plus', input: 2, cached: 0.2, output: 8, note: '视觉理解参考价' },
    ],
  },
  {
    id: 'zhipu', name: '智谱 AI', currency: 'CNY',
    models: [
      { id: 'glm-5.4', name: 'GLM-5.4', input: 8, cached: 2, output: 28, aliases: ['glm-5-4'] },
      { id: 'glm-5.3', name: 'GLM-5.3', input: 8, cached: 2, output: 28 },
      { id: 'glm-5.3-flash', name: 'GLM-5.3 Flash', input: 0.5, cached: 0.1, output: 1.7, note: '参考价' },
    ],
  },
  {
    id: 'minimax', name: 'MiniMax', currency: 'CNY',
    models: [
      { id: 'minimax-h3', name: 'MiniMax H3', second: 0.5, input: 2.1, cached: 0.21, output: 8.4, aliases: ['minimax-h3-01'], note: '视频 768P 标准版约 0.5 元/秒；文本编译按 M3 参考价' },
      { id: 'minimax-h3-max', name: 'MiniMax H3 Max', second: 0.97, note: '视频 768P 参考价' },
      { id: 'minimax-m3', name: 'MiniMax M3', input: 2.1, cached: 0.21, output: 8.4, aliases: ['minimax-m3.1'] },
      { id: 'minimax-m3.1-flash', name: 'MiniMax M3.1 Flash', input: 1, cached: 0.1, output: 4, note: '输出为参考价' },
    ],
  },
  {
    id: 'doubao', name: '字节豆包', currency: 'CNY',
    models: [
      { id: 'doubao-seedance-2-0', name: 'Doubao Seedance 2.0', second: 1, aliases: ['doubao-seedance-2.0', 'seedance-2.0', 'seedance-2-0'], note: '视频约 1 元/秒' },
      { id: 'doubao-seedance-2-0-mini', name: 'Doubao Seedance 2.0 mini', second: 0.5, aliases: ['doubao-seedance-2.0-mini', 'seedance-2.0-mini'], note: '视频约 0.5 元/秒' },
      { id: 'doubao-seedance-1-0-pro', name: 'Doubao Seedance 1.0 Pro', second: 0.73, aliases: ['doubao-seedance-1.0-pro', 'seedance-1-0-pro'], note: '约 3.67 元 / 5 秒 1080P' },
      { id: 'doubao-seed-1.6', name: 'Doubao Seed 1.6', input: 0.8, cached: 0.08, output: 8, aliases: ['doubao-seed-1-6', 'doubao-seed-1.6-thinking', 'doubao-seed-1-6-thinking'] },
    ],
  },
  {
    id: 'moonshot', name: '月之暗面 Kimi', currency: 'CNY',
    models: [
      { id: 'kimi-k2.6', name: 'Kimi K2.6', input: 6.8, cached: 1.36, output: 27, note: '参考价' },
      { id: 'kimi-k2.7-code', name: 'Kimi K2.7 Code', input: 6.5, cached: 1.3, output: 27, note: '参考价' },
    ],
  },
]

const LOCAL_MODEL_PATTERN = /(?:^|[/:_-])(?:local|comfyui|sdxl|flux|stable-diffusion|pruned|gguf|qwen3vl|qwen2vl)(?:[/:_-]|$)/i

function round4(value) {
  return Math.round(value * 1e4) / 1e4
}

function round6(value) {
  return Math.round(value * 1e6) / 1e6
}

function normalizeKey(value) {
  let key = String(value || '').trim().toLowerCase()
  if (!key) return ''
  const slash = key.lastIndexOf('/')
  if (slash >= 0) key = key.slice(slash + 1)
  return key.trim()
}

const modelIndex = new Map()
for (const provider of PROVIDERS) {
  for (const model of provider.models) {
    const entry = { ...model, provider: provider.name, provider_id: provider.id, currency: provider.currency }
    for (const rawKey of [model.id, ...(model.aliases || [])]) {
      const key = normalizeKey(rawKey)
      if (key) modelIndex.set(key, entry)
    }
  }
}
const sortedKeys = [...modelIndex.keys()].sort((a, b) => b.length - a.length)

/** @param {unknown} model */
function findModelPrice(model) {
  const key = normalizeKey(model)
  if (!key) return null
  const exact = modelIndex.get(key)
  if (exact) return exact
  for (const candidate of sortedKeys) {
    if (key.startsWith(candidate + '-') || key.startsWith(candidate + ':') || key.startsWith(candidate + '@')) return modelIndex.get(candidate)
  }
  return null
}

/** @param {unknown} model */
function isLocalModel(model) {
  const key = normalizeKey(model)
  return Boolean(key) && (key.startsWith('local') || LOCAL_MODEL_PATTERN.test(key))
}

/** @param {number | undefined} value @param {string} currency */
function toCny(value, currency) {
  if (value == null) return null
  return round4(currency === 'USD' ? value * USD_TO_CNY : value)
}

function pricingCatalog() {
  return {
    updated_at: PRICING_UPDATED_AT,
    usd_to_cny: USD_TO_CNY,
    providers: PROVIDERS.map((provider) => ({
      id: provider.id,
      name: provider.name,
      currency: provider.currency,
      models: provider.models.map((model) => ({
        id: model.id,
        name: model.name,
        input_cny: toCny(model.input, provider.currency),
        cached_cny: toCny(model.cached, provider.currency),
        output_cny: toCny(model.output, provider.currency),
        image_cny: toCny(model.image, provider.currency),
        second_cny: toCny(model.second, provider.currency),
        note: model.note || '',
      })),
    })),
  }
}

/**
 * Estimate the cost of one recorded AI usage row in CNY.
 * @param {{ ok?: number | boolean, kind?: string, model?: string, unit?: string, units?: number, input_tokens?: number, output_tokens?: number, cached_tokens?: number }} row
 */
function estimateUsageCost(row) {
  const model = String(row?.model || '')
  const ok = row?.ok !== 0 && row?.ok !== false
  if (!ok) return { cost_cny: 0, priced: true, local: isLocalModel(model) }
  if (isLocalModel(model)) return { cost_cny: 0, priced: true, local: true }
  const price = findModelPrice(model)
  if (!price) return { cost_cny: 0, priced: false, local: false }
  const rate = price.currency === 'USD' ? USD_TO_CNY : 1
  const units = Number(row.units) > 0 ? Number(row.units) : 0
  if (row.unit === 'image' && units > 0 && price.image != null) {
    return { cost_cny: round6(units * price.image * rate), priced: true, local: false }
  }
  if (row.unit === 'second' && units > 0 && price.second != null) {
    return { cost_cny: round6(units * price.second * rate), priced: true, local: false }
  }
  if (price.input == null && price.output == null) {
    if (price.image != null && (row.kind === 'image' || units > 0)) {
      return { cost_cny: round6((units || 1) * price.image * rate), priced: true, local: false }
    }
    if (price.second != null && row.kind === 'video' && units > 0) {
      return { cost_cny: round6(units * price.second * rate), priced: true, local: false }
    }
    return { cost_cny: 0, priced: false, local: false }
  }
  const input = Math.max(0, Number(row.input_tokens) || 0)
  const output = Math.max(0, Number(row.output_tokens) || 0)
  const cached = Math.min(input, Math.max(0, Number(row.cached_tokens) || 0))
  const cachedPrice = price.cached != null ? price.cached : (price.input || 0)
  const raw = ((input - cached) * (price.input || 0) + cached * cachedPrice + output * (price.output || 0)) / 1e6
  return { cost_cny: round6(raw * rate), priced: true, local: false }
}

module.exports = {
  PRICING_UPDATED_AT,
  USD_TO_CNY,
  pricingCatalog,
  findModelPrice,
  isLocalModel,
  estimateUsageCost,
}
