// @ts-check
/** @import { Store } from './store.cjs' */

const ACTIVE_STATUSES = new Set(['PENDING', 'SUBMITTING', 'QUEUED', 'RUNNING'])
const VALID_RANGES = new Set(['today', '7d', '30d', 'all'])
const MAX_BREAKDOWN_ITEMS = 6

/** @param {string | null | undefined} value @returns {'today' | '7d' | '30d' | 'all'} */
function normalizeHistoryRange(value) {
  const normalized = String(value || '').trim().toLowerCase()
  return /** @type {'today' | '7d' | '30d' | 'all'} */ (VALID_RANGES.has(normalized) ? normalized : 'all')
}

/** @param {Date} date */
function startOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

/** @param {string | null | undefined} range @param {Date} [now] */
function rangeCutoffIso(range, now = new Date()) {
  const key = normalizeHistoryRange(range)
  if (key === 'all') return null
  const start = startOfLocalDay(now)
  if (key === '7d') start.setDate(start.getDate() - 6)
  else if (key === '30d') start.setDate(start.getDate() - 29)
  return start.toISOString()
}

/** @param {number} value */
function pad2(value) {
  return String(value).padStart(2, '0')
}

/** @param {Date} date */
function localDayKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** @param {Date} date */
function localMonthKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`
}

/** @param {number} value */
function round1(value) {
  return Math.round(value * 10) / 10
}

/** @param {unknown} value */
function positiveSeconds(value) {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0
}

/**
 * @param {'today' | '7d' | '30d' | 'all'} range
 * @param {Date} now
 * @param {number | null} earliestMs
 */
function buildTrendBuckets(range, now, earliestMs) {
  /** @type {Array<{key:string,label:string,total:number,succeeded:number,failed:number,active:number,duration_seconds:number}>} */
  const buckets = []
  const todayStart = startOfLocalDay(now)

  if (range === 'today') {
    for (let hour = 0; hour < 24; hour += 2) {
      const key = `${localDayKey(todayStart)}T${pad2(hour)}`
      buckets.push({ key, label: `${pad2(hour)}:00`, total: 0, succeeded: 0, failed: 0, active: 0, duration_seconds: 0 })
    }
    return { granularity: /** @type {'hour'} */ ('hour'), buckets }
  }

  if (range === '7d' || range === '30d') {
    const days = range === '7d' ? 7 : 30
    for (let index = days - 1; index >= 0; index -= 1) {
      const cursor = new Date(todayStart)
      cursor.setDate(todayStart.getDate() - index)
      buckets.push({
        key: localDayKey(cursor),
        label: `${cursor.getMonth() + 1}/${cursor.getDate()}`,
        total: 0, succeeded: 0, failed: 0, active: 0, duration_seconds: 0,
      })
    }
    return { granularity: /** @type {'day'} */ ('day'), buckets }
  }

  const earliestDay = earliestMs !== null ? startOfLocalDay(new Date(earliestMs)) : new Date(todayStart)
  const spanDays = Math.max(1, Math.round((todayStart.getTime() - earliestDay.getTime()) / 86400000) + 1)

  if (spanDays <= 45) {
    const days = Math.max(14, spanDays)
    for (let index = days - 1; index >= 0; index -= 1) {
      const cursor = new Date(todayStart)
      cursor.setDate(todayStart.getDate() - index)
      buckets.push({
        key: localDayKey(cursor),
        label: `${cursor.getMonth() + 1}/${cursor.getDate()}`,
        total: 0, succeeded: 0, failed: 0, active: 0, duration_seconds: 0,
      })
    }
    return { granularity: /** @type {'day'} */ ('day'), buckets }
  }

  const startMonth = new Date(earliestDay.getFullYear(), earliestDay.getMonth(), 1)
  const endMonth = new Date(todayStart.getFullYear(), todayStart.getMonth(), 1)
  const totalMonths = (endMonth.getFullYear() - startMonth.getFullYear()) * 12 + (endMonth.getMonth() - startMonth.getMonth()) + 1
  const visibleMonths = Math.min(18, Math.max(6, totalMonths))
  for (let index = visibleMonths - 1; index >= 0; index -= 1) {
    const cursor = new Date(endMonth.getFullYear(), endMonth.getMonth() - index, 1)
    buckets.push({
      key: localMonthKey(cursor),
      label: `${cursor.getFullYear()}/${pad2(cursor.getMonth() + 1)}`,
      total: 0, succeeded: 0, failed: 0, active: 0, duration_seconds: 0,
    })
  }
  return { granularity: /** @type {'month'} */ ('month'), buckets }
}

/**
 * @param {Date} date
 * @param {'hour' | 'day' | 'month'} granularity
 */
function bucketKeyForDate(date, granularity) {
  if (granularity === 'hour') {
    const evenHour = Math.floor(date.getHours() / 2) * 2
    return `${localDayKey(date)}T${pad2(evenHour)}`
  }
  if (granularity === 'month') return localMonthKey(date)
  return localDayKey(date)
}

/**
 * @param {InstanceType<typeof Store>} store
 * @param {{ range?: string, keyword?: string, now?: Date }} [options]
 */
function buildVideoHistoryOverview(store, options = {}) {
  const range = normalizeHistoryRange(options.range)
  const keyword = String(options.keyword || '').trim().toLowerCase()
  const now = options.now instanceof Date ? options.now : new Date()
  const cutoffIso = rangeCutoffIso(range, now)
  const cutoffMs = cutoffIso ? Date.parse(cutoffIso) : null
  const todayStartMs = startOfLocalDay(now).getTime()

  let where = `kind='video' AND coalesce(json_extract(body,'$.copied_from_video_id'),'')=''`
  /** @type {any[]} */
  const args = []
  if (keyword) {
    store.checkExternalWrites()
    store.search ||= require('./history-search.cjs').historySearch(store.db)
    const filter = store.search.filter(keyword, /** @param {string} id */ id => store.get(id))
    where += ' AND rowid IN (SELECT rowid FROM temp.video_text WHERE ' + filter.sql + ')'
    args.push(...filter.args)
  }

  const query = `SELECT body, updated FROM documents INDEXED BY documents_video_history WHERE ${where}`
  const projectsCache = new Map()
  const segmentsCache = new Map()
  /** @param {Map<string, any>} cache @param {string | undefined} id */
  const lookup = (cache, id) => {
    if (!id) return null
    if (!cache.has(id)) cache.set(id, store.get(id))
    return cache.get(id)
  }

  /** @type {Array<{video:any, timestampMs:number, isSucceeded:boolean, isFailed:boolean, isActive:boolean, durationSeconds:number}>} */
  const matched = []
  let todayCount = 0
  let todayDurationSeconds = 0
  /** @type {number | null} */
  let earliestMs = null

  for (const row of store.db.prepare(query).iterate(...args)) {
    const video = JSON.parse(String(row.body))
    const rawTime = video.created_at || row.updated
    const timestampMs = Date.parse(String(rawTime || ''))
    const validMs = Number.isFinite(timestampMs) ? timestampMs : now.getTime()
    const status = String(video.status || '')
    const isSucceeded = status === 'SUCCEEDED'
    const isFailed = status === 'FAILED'
    const isActive = ACTIVE_STATUSES.has(status)
    const durationSeconds = isSucceeded ? positiveSeconds(video.duration_seconds) : 0

    if (validMs >= todayStartMs) {
      todayCount += 1
      todayDurationSeconds += durationSeconds
    }

    if (cutoffMs !== null && validMs < cutoffMs) continue
    if (earliestMs === null || validMs < earliestMs) earliestMs = validMs
    matched.push({ video, timestampMs: validMs, isSucceeded, isFailed, isActive, durationSeconds })
  }

  const { granularity, buckets } = buildTrendBuckets(range, now, earliestMs)
  const bucketMap = new Map(buckets.map((bucket) => [bucket.key, bucket]))
  const modelMap = new Map()
  const projectMap = new Map()

  let succeeded = 0
  let failed = 0
  let active = 0
  let quickCount = 0
  let segmentCount = 0
  let totalDurationSeconds = 0

  for (const entry of matched) {
    const { video, timestampMs, isSucceeded, isFailed, isActive, durationSeconds } = entry
    if (isSucceeded) succeeded += 1
    else if (isFailed) failed += 1
    else if (isActive) active += 1
    totalDurationSeconds += durationSeconds

    const isSegment = Boolean(video.segment_id)
    if (isSegment) segmentCount += 1
    else quickCount += 1

    const bucket = bucketMap.get(bucketKeyForDate(new Date(timestampMs), granularity))
    if (bucket) {
      bucket.total += 1
      if (isSucceeded) bucket.succeeded += 1
      else if (isFailed) bucket.failed += 1
      else if (isActive) bucket.active += 1
      bucket.duration_seconds = round1(bucket.duration_seconds + durationSeconds)
    }

    const modelKey = String(video.model_name || '').trim() || '未知模型'
    const modelStat = modelMap.get(modelKey) || {
      model_name: modelKey, count: 0, succeeded: 0, failed: 0, duration_seconds: 0,
    }
    modelStat.count += 1
    if (isSucceeded) modelStat.succeeded += 1
    else if (isFailed) modelStat.failed += 1
    modelStat.duration_seconds = round1(modelStat.duration_seconds + durationSeconds)
    modelMap.set(modelKey, modelStat)

    let projectKey = '__quick__'
    let projectTitle = '快速生成'
    let sourceType = 'QUICK'
    if (isSegment) {
      const segment = lookup(segmentsCache, video.segment_id)
      const projectId = video.project_id || segment?.project_id || '__unknown_project__'
      const project = projectId !== '__unknown_project__' ? lookup(projectsCache, projectId) : null
      projectKey = `project:${projectId}`
      projectTitle = project?.title || '未命名项目'
      sourceType = 'SEGMENT'
    }
    const projectStat = projectMap.get(projectKey) || {
      id: projectKey, title: projectTitle, source_type: sourceType, count: 0, succeeded: 0, duration_seconds: 0,
    }
    projectStat.count += 1
    if (isSucceeded) projectStat.succeeded += 1
    projectStat.duration_seconds = round1(projectStat.duration_seconds + durationSeconds)
    projectMap.set(projectKey, projectStat)
  }

  const total = matched.length
  const settled = succeeded + failed
  const successRate = settled > 0 ? round1((succeeded / settled) * 100) : null
  const avgDurationSeconds = succeeded > 0 ? round1(totalDurationSeconds / succeeded) : 0

  /** @param {Array<any>} rows @param {(rest: Array<any>) => any} collapse */
  const finalizeBreakdown = (rows, collapse) => {
    const sorted = rows.sort((a, b) => b.count - a.count || b.duration_seconds - a.duration_seconds)
    const top = sorted.length > MAX_BREAKDOWN_ITEMS
      ? [...sorted.slice(0, MAX_BREAKDOWN_ITEMS - 1), collapse(sorted.slice(MAX_BREAKDOWN_ITEMS - 1))]
      : sorted
    return top.map((item) => ({
      ...item,
      duration_seconds: round1(item.duration_seconds),
      share: total > 0 ? round1((item.count / total) * 100) : 0,
    }))
  }

  const models = finalizeBreakdown([...modelMap.values()], (rest) => ({
    model_name: '__other__',
    count: rest.reduce((sum, item) => sum + item.count, 0),
    succeeded: rest.reduce((sum, item) => sum + item.succeeded, 0),
    failed: rest.reduce((sum, item) => sum + item.failed, 0),
    duration_seconds: rest.reduce((sum, item) => sum + item.duration_seconds, 0),
  }))

  const projects = finalizeBreakdown([...projectMap.values()], (rest) => ({
    id: '__other__',
    title: `其他 ${rest.length} 个项目`,
    source_type: 'OTHER',
    count: rest.reduce((sum, item) => sum + item.count, 0),
    succeeded: rest.reduce((sum, item) => sum + item.succeeded, 0),
    duration_seconds: rest.reduce((sum, item) => sum + item.duration_seconds, 0),
  }))

  return {
    range,
    granularity,
    summary: {
      total,
      succeeded,
      active,
      failed,
      success_rate: successRate,
      total_duration_seconds: round1(totalDurationSeconds),
      avg_duration_seconds: avgDurationSeconds,
      quick_count: quickCount,
      segment_count: segmentCount,
      today_count: todayCount,
      today_duration_seconds: round1(todayDurationSeconds),
    },
    trend: buckets,
    models,
    projects,
  }
}

module.exports = {
  buildVideoHistoryOverview,
  normalizeHistoryRange,
  rangeCutoffIso,
  startOfLocalDay,
  localDayKey,
  localMonthKey,
}
