const { estimateTokens } = require('./estimate-tokens.mjs')
const { estimateUsageCost, pricingCatalog } = require('./model-pricing.cjs')
const {
  normalizeHistoryRange,
  rangeCutoffIso,
  startOfLocalDay,
  localDayKey,
  localMonthKey,
} = require('./history-overview.cjs')

const RECENT_LIMIT = 40
const readyStores = new WeakSet()

function round6(value) {
  return Math.round(value * 1e6) / 1e6
}

function ensureTable(store) {
  if (readyStores.has(store)) return
  store.db.exec(`CREATE TABLE IF NOT EXISTS ai_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time TEXT NOT NULL,
    stage TEXT NOT NULL,
    kind TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'estimated',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    ok INTEGER NOT NULL DEFAULT 1,
    error TEXT NOT NULL DEFAULT '',
    units REAL NOT NULL DEFAULT 0,
    unit TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS ai_usage_time ON ai_usage(time DESC, id DESC);`)
  const columns = new Set(store.db.prepare('PRAGMA table_info(ai_usage)').all().map((column) => column.name))
  if (!columns.has('units')) store.db.exec('ALTER TABLE ai_usage ADD COLUMN units REAL NOT NULL DEFAULT 0')
  if (!columns.has('unit')) store.db.exec("ALTER TABLE ai_usage ADD COLUMN unit TEXT NOT NULL DEFAULT ''")
  readyStores.add(store)
}

function tokenCount(value) {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric) : 0
}

function promptText(value) {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value.map((part) => {
    if (typeof part === 'string') return part
    if (part && typeof part.text === 'string') return part.text
    return ''
  }).join('\n')
}

function cachedTokenCount(usage, input) {
  if (!input) return 0
  const cached = tokenCount(
    usage?.prompt_tokens_details?.cached_tokens
      ?? usage?.prompt_cache_hit_tokens
      ?? usage?.input_tokens_details?.cached_tokens,
  )
  return Math.min(input, cached)
}

/** @param {any} usage @param {unknown} prompt @param {unknown} output */
function usageTokens(usage, prompt, output) {
  const rawInput = tokenCount(usage?.prompt_tokens ?? usage?.input_tokens)
  const rawOutput = tokenCount(usage?.completion_tokens ?? usage?.output_tokens)
  const rawTotal = tokenCount(usage?.total_tokens)
  const cached = cachedTokenCount(usage, rawInput)
  if (rawInput > 0 || rawOutput > 0 || rawTotal > 0) {
    let input = rawInput
    let outputTokens = rawOutput
    if (!input && rawTotal > 0 && outputTokens > 0 && rawTotal > outputTokens) input = rawTotal - outputTokens
    if (!outputTokens && input > 0 && rawTotal > input) outputTokens = rawTotal - input
    if (!outputTokens && !rawTotal) {
      const text = promptText(output)
      if (text) outputTokens = estimateTokens(text)
    }
    return {
      input_tokens: input,
      output_tokens: outputTokens,
      cached_tokens: cached,
      total_tokens: rawTotal > 0 ? rawTotal : input + outputTokens,
      source: 'api',
    }
  }
  const input = estimateTokens(promptText(prompt))
  const outputTokens = estimateTokens(promptText(output))
  return {
    input_tokens: input,
    output_tokens: outputTokens,
    cached_tokens: 0,
    total_tokens: input + outputTokens,
    source: 'estimated',
  }
}

function recordAiUsage(store, entry) {
  if (!store?.db || !entry) return
  ensureTable(store)
  const ok = entry.ok !== false
  const tokens = ok
    ? usageTokens(entry.usage, entry.prompt, entry.output)
    : { input_tokens: 0, output_tokens: 0, cached_tokens: 0, total_tokens: 0, source: 'none' }
  const time = entry.time instanceof Date
    ? entry.time.toISOString()
    : typeof entry.time === 'string' && entry.time ? entry.time : new Date().toISOString()
  const durationMs = Number.isFinite(Number(entry.durationMs)) ? Math.max(0, Math.round(Number(entry.durationMs))) : 0
  const units = Number.isFinite(Number(entry.units)) && Number(entry.units) > 0 ? Number(entry.units) : 0
  const unit = String(entry.unit || '').trim().slice(0, 16)
  store.db.prepare(`INSERT INTO ai_usage(time,stage,kind,model,input_tokens,output_tokens,cached_tokens,total_tokens,source,duration_ms,ok,error,units,unit)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    time,
    String(entry.stage || '').trim() || '未分类',
    String(entry.kind || '').trim() || 'text',
    String(entry.model || '').trim() || '未知模型',
    tokens.input_tokens,
    tokens.output_tokens,
    tokens.cached_tokens,
    tokens.total_tokens,
    tokens.source,
    durationMs,
    ok ? 1 : 0,
    String(entry.error || '').slice(0, 300),
    units,
    unit,
  )
}

function recorder(store) {
  return (entry) => recordAiUsage(store, entry)
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

function round1(value) {
  return Math.round(value * 10) / 10
}

function emptyBucket(key, label) {
  return { key, label, calls: 0, tokens: 0, input_tokens: 0, output_tokens: 0, cost_cny: 0, models: [] }
}

function buildUsageBuckets(range, now, earliestMs) {
  const buckets = []
  const todayStart = startOfLocalDay(now)
  if (range === 'today') {
    for (let hour = 0; hour < 24; hour += 2) {
      buckets.push(emptyBucket(`${localDayKey(todayStart)}T${pad2(hour)}`, `${pad2(hour)}:00`))
    }
    return { granularity: 'hour', buckets }
  }
  if (range === '7d' || range === '30d') {
    const days = range === '7d' ? 7 : 30
    for (let index = days - 1; index >= 0; index -= 1) {
      const cursor = new Date(todayStart)
      cursor.setDate(todayStart.getDate() - index)
      buckets.push(emptyBucket(localDayKey(cursor), `${cursor.getMonth() + 1}/${cursor.getDate()}`))
    }
    return { granularity: 'day', buckets }
  }
  const earliestDay = earliestMs !== null ? startOfLocalDay(new Date(earliestMs)) : new Date(todayStart)
  const spanDays = Math.max(1, Math.round((todayStart.getTime() - earliestDay.getTime()) / 86400000) + 1)
  if (spanDays <= 45) {
    const days = Math.max(14, spanDays)
    for (let index = days - 1; index >= 0; index -= 1) {
      const cursor = new Date(todayStart)
      cursor.setDate(todayStart.getDate() - index)
      buckets.push(emptyBucket(localDayKey(cursor), `${cursor.getMonth() + 1}/${cursor.getDate()}`))
    }
    return { granularity: 'day', buckets }
  }
  const startMonth = new Date(earliestDay.getFullYear(), earliestDay.getMonth(), 1)
  const endMonth = new Date(todayStart.getFullYear(), todayStart.getMonth(), 1)
  const totalMonths = (endMonth.getFullYear() - startMonth.getFullYear()) * 12 + (endMonth.getMonth() - startMonth.getMonth()) + 1
  const visibleMonths = Math.min(18, Math.max(6, totalMonths))
  for (let index = visibleMonths - 1; index >= 0; index -= 1) {
    const cursor = new Date(endMonth.getFullYear(), endMonth.getMonth() - index, 1)
    buckets.push(emptyBucket(localMonthKey(cursor), `${cursor.getFullYear()}/${pad2(cursor.getMonth() + 1)}`))
  }
  return { granularity: 'month', buckets }
}

function bucketKeyForDate(date, granularity) {
  if (granularity === 'hour') {
    const evenHour = Math.floor(date.getHours() / 2) * 2
    return `${localDayKey(date)}T${pad2(evenHour)}`
  }
  if (granularity === 'month') return localMonthKey(date)
  return localDayKey(date)
}

function buildAiUsageOverview(store, options = {}) {
  const range = normalizeHistoryRange(options.range)
  const now = options.now instanceof Date ? options.now : new Date()
  const cutoffIso = rangeCutoffIso(range, now)
  const cutoffMs = cutoffIso ? Date.parse(cutoffIso) : null
  const todayStartMs = startOfLocalDay(now).getTime()
  ensureTable(store)

  const rows = store.db.prepare(`SELECT id,time,stage,kind,model,input_tokens,output_tokens,cached_tokens,
    total_tokens,source,duration_ms,ok,error,units,unit FROM ai_usage ORDER BY time DESC,id DESC`).all()

  const matched = []
  let earliestMs = null
  for (const row of rows) {
    const ms = Date.parse(String(row.time || ''))
    const validMs = Number.isFinite(ms) ? ms : now.getTime()
    if (cutoffMs !== null && validMs < cutoffMs) continue
    if (earliestMs === null || validMs < earliestMs) earliestMs = validMs
    matched.push({ row, timestampMs: validMs, cost: estimateUsageCost(row) })
  }

  const { granularity, buckets } = buildUsageBuckets(range, now, earliestMs)
  const bucketMap = new Map(buckets.map((bucket) => [bucket.key, bucket]))
  const bucketModelMaps = new Map()
  const modelMap = new Map()
  const stageMap = new Map()

  let totalCalls = 0
  let successCalls = 0
  let failedCalls = 0
  let inputTokens = 0
  let outputTokens = 0
  let cachedTokens = 0
  let totalTokens = 0
  let estimatedCalls = 0
  let estimatedTokens = 0
  let todayCalls = 0
  let todayTokens = 0
  let totalCost = 0
  let todayCost = 0
  let unpricedCalls = 0

  const bump = (map, field, key, row, cost) => {
    const item = map.get(key) || {
      [field]: key, calls: 0, input_tokens: 0, output_tokens: 0, cached_tokens: 0,
      total_tokens: 0, failed_calls: 0, estimated_calls: 0, cost_cny: 0, unpriced_calls: 0,
    }
    item.calls += 1
    item.input_tokens += tokenCount(row.input_tokens)
    item.output_tokens += tokenCount(row.output_tokens)
    item.cached_tokens += tokenCount(row.cached_tokens)
    item.total_tokens += tokenCount(row.total_tokens)
    item.cost_cny += cost.cost_cny
    if (!cost.priced) item.unpriced_calls += 1
    if (!row.ok) item.failed_calls += 1
    if (row.ok && row.source === 'estimated') item.estimated_calls += 1
    map.set(key, item)
  }

  for (const { row, timestampMs, cost } of matched) {
    const input = tokenCount(row.input_tokens)
    const output = tokenCount(row.output_tokens)
    const cached = tokenCount(row.cached_tokens)
    const tokens = tokenCount(row.total_tokens)
    const estimated = Boolean(row.ok) && row.source === 'estimated'
    totalCalls += 1
    if (row.ok) successCalls += 1
    else failedCalls += 1
    inputTokens += input
    outputTokens += output
    cachedTokens += cached
    totalTokens += tokens
    totalCost += cost.cost_cny
    if (!cost.priced) unpricedCalls += 1
    if (estimated) {
      estimatedCalls += 1
      estimatedTokens += tokens
    }
    if (timestampMs >= todayStartMs) {
      todayCalls += 1
      todayTokens += tokens
      todayCost += cost.cost_cny
    }
    const modelName = String(row.model || '').trim() || '未知模型'
    const bucket = bucketMap.get(bucketKeyForDate(new Date(timestampMs), granularity))
    if (bucket) {
      bucket.calls += 1
      bucket.tokens += tokens
      bucket.input_tokens += input
      bucket.output_tokens += output
      bucket.cost_cny += cost.cost_cny
      let bucketModels = bucketModelMaps.get(bucket.key)
      if (!bucketModels) {
        bucketModels = new Map()
        bucketModelMaps.set(bucket.key, bucketModels)
      }
      const segment = bucketModels.get(modelName) || {
        model: modelName, calls: 0, input_tokens: 0, output_tokens: 0, tokens: 0, cost_cny: 0,
      }
      segment.calls += 1
      segment.input_tokens += input
      segment.output_tokens += output
      segment.tokens += tokens
      segment.cost_cny += cost.cost_cny
      bucketModels.set(modelName, segment)
    }
    bump(modelMap, 'model', modelName, row, cost)
    bump(stageMap, 'stage', String(row.stage || '').trim() || '未分类', row, cost)
  }

  for (const bucket of buckets) {
    bucket.cost_cny = round6(bucket.cost_cny)
    const bucketModels = bucketModelMaps.get(bucket.key)
    bucket.models = bucketModels
      ? [...bucketModels.values()]
        .map((segment) => ({ ...segment, cost_cny: round6(segment.cost_cny) }))
        .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls || a.model.localeCompare(b.model))
      : []
  }

  const finalize = (map, field) => [...map.values()]
    .sort((a, b) => b.total_tokens - a.total_tokens || b.calls - a.calls || String(a[field]).localeCompare(String(b[field])))
    .map((item) => ({
      ...item,
      cost_cny: round6(item.cost_cny),
      share: totalCalls > 0 ? round1((item.calls / totalCalls) * 100) : 0,
      token_share: totalTokens > 0 ? round1((item.total_tokens / totalTokens) * 100) : 0,
    }))

  const recent = matched.slice(0, RECENT_LIMIT).map(({ row, cost }) => ({
    id: Number(row.id),
    time: String(row.time),
    stage: String(row.stage),
    kind: String(row.kind),
    model: String(row.model),
    input_tokens: tokenCount(row.input_tokens),
    output_tokens: tokenCount(row.output_tokens),
    cached_tokens: tokenCount(row.cached_tokens),
    total_tokens: tokenCount(row.total_tokens),
    source: String(row.source),
    duration_ms: tokenCount(row.duration_ms),
    ok: Boolean(row.ok),
    error: String(row.error || ''),
    units: Number(row.units) > 0 ? Number(row.units) : 0,
    unit: String(row.unit || ''),
    cost_cny: cost.cost_cny,
    priced: cost.priced,
  }))

  return {
    range,
    granularity,
    summary: {
      total_calls: totalCalls,
      success_calls: successCalls,
      failed_calls: failedCalls,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cached_tokens: cachedTokens,
      total_tokens: totalTokens,
      estimated_calls: estimatedCalls,
      estimated_tokens: estimatedTokens,
      today_calls: todayCalls,
      today_tokens: todayTokens,
      avg_tokens_per_call: totalCalls > 0 ? Math.round(totalTokens / totalCalls) : 0,
      cost_cny: round6(totalCost),
      today_cost_cny: round6(todayCost),
      unpriced_calls: unpricedCalls,
    },
    trend: buckets,
    models: finalize(modelMap, 'model'),
    stages: finalize(stageMap, 'stage'),
    recent,
    catalog: pricingCatalog(),
  }
}

module.exports = {
  recordAiUsage,
  recorder,
  usageTokens,
  buildAiUsageOverview,
}
