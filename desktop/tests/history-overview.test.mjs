import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { Store } = require('../desktop/store.cjs')
const { buildVideoHistoryOverview } = require('../desktop/history-overview.cjs')

function withTempStore(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-history-overview-'))
  const store = new Store(dir)
  try {
    return fn(store)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('buildVideoHistoryOverview returns empty buckets and null success rate for empty store', () => {
  withTempStore((store) => {
    const now = new Date(2026, 11, 18, 14, 30, 0)
    const overview = buildVideoHistoryOverview(store, { range: '7d', now })
    assert.equal(overview.range, '7d')
    assert.equal(overview.granularity, 'day')
    assert.equal(overview.summary.total, 0)
    assert.equal(overview.summary.success_rate, null)
    assert.equal(overview.summary.total_duration_seconds, 0)
    assert.equal(overview.trend.length, 7)
    assert.deepEqual(overview.models, [])
    assert.deepEqual(overview.projects, [])
  })
})

test('buildVideoHistoryOverview aggregates duration, success rate, models, projects, and excludes copies', () => {
  withTempStore((store) => {
    const now = new Date(2026, 11, 18, 14, 30, 0)
    const todayMorning = new Date(2026, 11, 18, 9, 15, 0).toISOString()
    const threeDaysAgo = new Date(2026, 11, 15, 16, 0, 0).toISOString()
    const twentyDaysAgo = new Date(2026, 10, 28, 10, 0, 0).toISOString()

    const project = store.put('project', { id: 'proj-1', title: '雨夜归途' })
    const segment = store.put('segment', { id: 'seg-1', project_id: project.id, episode_id: 'ep-1', segment_index: 1 }, 'ep-1')

    store.put('video', {
      id: 'v-1', status: 'SUCCEEDED', model_name: 'MiniMax-H3', duration_seconds: 6,
      segment_id: segment.id, project_id: project.id, prompt_snapshot: '雨夜街头镜头', created_at: todayMorning,
    }, segment.id)
    store.put('video', {
      id: 'v-2', status: 'FAILED', model_name: 'MiniMax-H3', duration_seconds: 6,
      segment_id: segment.id, project_id: project.id, prompt_snapshot: '雨夜失败尝试', created_at: todayMorning,
    }, segment.id)
    store.put('video', {
      id: 'v-3', status: 'RUNNING', model_name: 'FrameMark-H3-Q3', duration_seconds: 5,
      prompt_snapshot: '海边日出快速生成', created_at: threeDaysAgo,
    }, 'quick')
    store.put('video', {
      id: 'v-4', status: 'SUCCEEDED', model_name: 'FrameMark-H3-Q3', duration_seconds: 10,
      prompt_snapshot: '早期的风景镜头', created_at: twentyDaysAgo,
    }, 'quick')
    // Copied take must be excluded from history and overview
    store.put('video', {
      id: 'v-copy', status: 'SUCCEEDED', model_name: 'MiniMax-H3', duration_seconds: 6,
      copied_from_video_id: 'v-1', created_at: todayMorning,
    }, segment.id)

    const allOverview = buildVideoHistoryOverview(store, { range: 'all', now })
    assert.equal(allOverview.summary.total, 4)
    assert.equal(allOverview.summary.succeeded, 2)
    assert.equal(allOverview.summary.failed, 1)
    assert.equal(allOverview.summary.active, 1)
    assert.equal(allOverview.summary.success_rate, 66.7)
    assert.equal(allOverview.summary.total_duration_seconds, 16)
    assert.equal(allOverview.summary.avg_duration_seconds, 8)
    assert.equal(allOverview.summary.segment_count, 2)
    assert.equal(allOverview.summary.quick_count, 2)
    assert.equal(allOverview.summary.today_count, 2)
    assert.equal(allOverview.summary.today_duration_seconds, 6)
    assert.equal(allOverview.models.length, 2)
    assert.equal(allOverview.projects.length, 2)
    assert.ok(allOverview.projects.some((item) => item.title === '雨夜归途' && item.count === 2))
    assert.ok(allOverview.projects.some((item) => item.source_type === 'QUICK' && item.count === 2))

    const weekOverview = buildVideoHistoryOverview(store, { range: '7d', now })
    assert.equal(weekOverview.summary.total, 3)
    assert.equal(weekOverview.summary.total_duration_seconds, 6)
    assert.equal(weekOverview.trend.length, 7)

    const todayOverview = buildVideoHistoryOverview(store, { range: 'today', now })
    assert.equal(todayOverview.granularity, 'hour')
    assert.equal(todayOverview.trend.length, 12)
    assert.equal(todayOverview.summary.total, 2)
    assert.equal(todayOverview.trend.find((b) => b.label === '08:00')?.total, 2)

    const keywordOverview = buildVideoHistoryOverview(store, { range: 'all', keyword: '雨夜', now })
    assert.equal(keywordOverview.summary.total, 2)
    assert.equal(keywordOverview.projects.length, 1)
    assert.equal(keywordOverview.projects[0].title, '雨夜归途')
  })
})

test('store.videoHistory respects range parameter alongside state filter', () => {
  withTempStore((store) => {
    const recentIso = new Date().toISOString()
    const oldIso = new Date(Date.now() - 15 * 86400000).toISOString()
    store.put('video', { id: 'recent-ok', status: 'SUCCEEDED', prompt_snapshot: 'recent', created_at: recentIso }, 'quick')
    store.put('video', { id: 'old-ok', status: 'SUCCEEDED', prompt_snapshot: 'old', created_at: oldIso }, 'quick')

    const all = store.videoHistory('ALL', 0, 20, '', 'all')
    assert.equal(all.total, 2)

    const week = store.videoHistory('ALL', 0, 20, '', '7d')
    assert.equal(week.total, 1)
    assert.equal(week.items[0].id, 'recent-ok')
  })
})

test('history keeps every source filterable and sums only recorded charges in their own units', () => {
  withTempStore(store => {
    for (let index = 1; index <= 7; index++) {
      store.put('project', { id: 'p' + index, title: '同名项目' })
      store.put('segment', { id: 's' + index, project_id: 'p' + index })
      store.put('video', { id: 'take' + index, segment_id: 's' + index, model_name: 'model' + index,
        provider_price: { currency: 'CNY', amount_micros: 35000 }, status: index === 7 ? 'FAILED' : 'SUCCEEDED' })
    }
    store.put('video', { status: 'SUCCEEDED', consumed_points: 20 })
    store.put('video', { status: 'SUCCEEDED', edit: { source_video_id: 'take1' },
      provider_price: { currency: 'CNY', amount_micros: 35000 } })
    const overview = buildVideoHistoryOverview(store)
    assert.equal(overview.projects.length, 8)
    assert.equal(overview.models.length, 8)
    assert.deepEqual(overview.summary.cost_micros, { CNY: 210000, points: 20000000 })
    assert.equal(overview.summary.priced_count, 7)
    const source = overview.projects.find(item => item.id === 'project:p6')
    assert.deepEqual(source.cost_micros, { CNY: 35000 })
    assert.deepEqual(store.videoHistory('ALL', 0, 20, '同名', 'all', source.id).items.map(v => v.id), ['take6'])
    assert.equal(store.videoHistory('ALL', 0, 20, '', 'all', '__quick__').total, 2)
  })
})
