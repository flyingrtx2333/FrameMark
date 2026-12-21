import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { Store } = require('../desktop/store.cjs')
const { aiClient } = require('../desktop/ai.cjs')
const { recordAiUsage, recorder, buildAiUsageOverview } = require('../desktop/ai-usage.cjs')
const { estimateUsageCost, pricingCatalog, findModelPrice } = require('../desktop/model-pricing.cjs')
const { startServer } = require('../desktop/server.cjs')

async function withTempStore(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-ai-usage-'))
  const store = new Store(dir)
  try {
    return await fn(store)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('buildAiUsageOverview aggregates tokens by model and stage with range filtering', async () => {
  await withTempStore((store) => {
    const now = new Date(2026, 11, 20, 14, 30, 0)
    const todayMorning = new Date(2026, 11, 20, 9, 15, 0).toISOString()
    const todayLater = new Date(2026, 11, 20, 10, 30, 0).toISOString()
    const threeDaysAgo = new Date(2026, 11, 17, 16, 0, 0).toISOString()
    const twentyDaysAgo = new Date(2026, 10, 30, 10, 0, 0).toISOString()

    recordAiUsage(store, {
      time: todayMorning, stage: '剧本生成', kind: 'text', model: 'gpt-5', durationMs: 1200,
      prompt: '写一个剧本', output: '正文',
      usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500, prompt_tokens_details: { cached_tokens: 200 } },
    })
    recordAiUsage(store, {
      time: todayLater, stage: '分镜生成', kind: 'vision', model: 'gpt-5', durationMs: 800,
      prompt: '把这段剧本拆成分镜', output: '[]',
    })
    recordAiUsage(store, {
      time: threeDaysAgo, stage: '分镜图生成', kind: 'image', model: 'gpt-image-1', durationMs: 3000,
      prompt: '雨夜街头', output: '',
      usage: { input_tokens: 300, output_tokens: 700, total_tokens: 1000 },
    })
    recordAiUsage(store, {
      time: twentyDaysAgo, stage: '视频生成', kind: 'video', model: 'doubao-seedance', durationMs: 5000,
      prompt: '镜头推进', output: '',
      usage: { completion_tokens: 400, total_tokens: 1000 },
    })
    recordAiUsage(store, {
      time: todayLater, stage: '分镜生成', kind: 'text', model: 'gpt-5', ok: false, error: '请求超时',
      prompt: '失败请求',
    })

    const all = buildAiUsageOverview(store, { range: 'all', now })
    const estimatedRow = all.recent.find((item) => item.stage === '分镜生成' && item.ok && item.source === 'estimated')
    assert.ok(estimatedRow, 'request without provider usage should be estimated')
    assert.ok(estimatedRow.total_tokens > 0)
    const expectedTotal = 1500 + estimatedRow.total_tokens + 1000 + 1000

    assert.equal(all.range, 'all')
    assert.equal(all.summary.total_calls, 5)
    assert.equal(all.summary.success_calls, 4)
    assert.equal(all.summary.failed_calls, 1)
    assert.equal(all.summary.input_tokens, 1000 + estimatedRow.input_tokens + 300 + 600)
    assert.equal(all.summary.output_tokens, 500 + estimatedRow.output_tokens + 700 + 400)
    assert.equal(all.summary.cached_tokens, 200)
    assert.equal(all.summary.total_tokens, expectedTotal)
    assert.equal(all.summary.estimated_calls, 1)
    assert.equal(all.summary.today_calls, 3)
    assert.equal(all.summary.today_tokens, 1500 + estimatedRow.total_tokens)

    assert.equal(all.models.length, 3)
    assert.equal(all.models[0].model, 'gpt-5')
    assert.equal(all.models[0].calls, 3)
    assert.equal(all.models[0].total_tokens, 1500 + estimatedRow.total_tokens)
    assert.equal(all.stages.length, 4)
    assert.equal(all.stages[0].stage, '剧本生成')
    const storyboard = all.stages.find((item) => item.stage === '分镜生成')
    assert.equal(storyboard.calls, 2)
    assert.equal(storyboard.failed_calls, 1)
    assert.equal(storyboard.total_tokens, estimatedRow.total_tokens)
    assert.equal(all.recent.length, 5)
    assert.equal(all.recent[0].time, todayLater)
    assert.equal(all.recent.at(-1).time, twentyDaysAgo)
    assert.equal(all.summary.unpriced_calls, 1)
    assert.ok(all.summary.cost_cny > 0)
    assert.ok(all.summary.today_cost_cny > 0)
    assert.equal(all.models.find((item) => item.model === 'gpt-image-1').cost_cny, 0.288)

    const week = buildAiUsageOverview(store, { range: '7d', now })
    assert.equal(week.summary.total_calls, 4)
    assert.equal(week.summary.total_tokens, 1500 + estimatedRow.total_tokens + 1000)
    assert.equal(week.trend.length, 7)
    assert.equal(week.models.some((item) => item.model === 'doubao-seedance'), false)

    const today = buildAiUsageOverview(store, { range: 'today', now })
    assert.equal(today.granularity, 'hour')
    assert.equal(today.trend.length, 12)
    assert.equal(today.summary.total_calls, 3)
    assert.equal(today.trend.find((bucket) => bucket.label === '08:00')?.calls, 1)
    assert.equal(today.trend.find((bucket) => bucket.label === '10:00')?.calls, 2)
  })
})

test('trend buckets break down calls, tokens and cost by model', async () => {
  await withTempStore((store) => {
    const now = new Date(2026, 11, 20, 14, 30, 0)
    const morning = new Date(2026, 11, 20, 9, 0, 0).toISOString()
    const afternoon = new Date(2026, 11, 20, 10, 0, 0).toISOString()
    recordAiUsage(store, {
      time: morning, stage: '剧本生成', kind: 'text', model: 'gpt-5',
      usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
    })
    recordAiUsage(store, {
      time: morning, stage: '分镜图生成', kind: 'image', model: 'gpt-image-1',
      usage: { input_tokens: 200, output_tokens: 800, total_tokens: 1000 },
    })
    recordAiUsage(store, {
      time: morning, stage: '分镜生成', kind: 'text', model: 'gpt-5', ok: false, error: '请求超时', prompt: '失败请求',
    })
    recordAiUsage(store, {
      time: afternoon, stage: '剧本生成', kind: 'text', model: 'gpt-5',
      usage: { prompt_tokens: 400, completion_tokens: 100, total_tokens: 500 },
    })

    const overview = buildAiUsageOverview(store, { range: 'today', now })
    const bucket = overview.trend.find((item) => item.label === '08:00')
    assert.ok(bucket)
    assert.equal(bucket.calls, 3)
    assert.equal(bucket.tokens, 2500)
    assert.equal(bucket.models.length, 2)
    assert.deepEqual(bucket.models.map((item) => item.model), ['gpt-5', 'gpt-image-1'])
    const gpt = bucket.models[0]
    assert.equal(gpt.calls, 2)
    assert.equal(gpt.tokens, 1500)
    assert.equal(gpt.input_tokens, 1000)
    assert.equal(gpt.output_tokens, 500)
    assert.ok(gpt.cost_cny > 0)
    const image = bucket.models[1]
    assert.equal(image.calls, 1)
    assert.equal(image.tokens, 1000)
    assert.equal(image.cost_cny, 0.288)
    assert.equal(bucket.models.reduce((sum, item) => sum + item.cost_cny, 0).toFixed(3), bucket.cost_cny.toFixed(3))
    assert.equal(bucket.models.reduce((sum, item) => sum + item.calls, 0), bucket.calls)
    assert.equal(bucket.models.reduce((sum, item) => sum + item.tokens, 0), bucket.tokens)

    const empty = overview.trend.find((item) => item.label === '12:00')
    assert.deepEqual(empty.models, [])
    const later = overview.trend.find((item) => item.label === '10:00')
    assert.equal(later.models.length, 1)
    assert.equal(later.models[0].model, 'gpt-5')
  })
})

test('aiClient records provider-reported and estimated usage with stage labels', async () => {
  await withTempStore(async (store) => {
    const originalFetch = global.fetch
    let requestCount = 0
    global.fetch = async (url) => {
      requestCount += 1
      if (String(url).includes('/images/generations')) {
        return {
          ok: true, status: 200, headers: new Headers(),
          json: async () => ({
            data: [{ b64_json: Buffer.from('fake-png').toString('base64') }],
            usage: { input_tokens: 20, output_tokens: 30, total_tokens: 50 },
          }),
        }
      }
      if (requestCount === 3) return { ok: false, status: 500, headers: new Headers() }
      return {
        ok: true, status: 200, headers: new Headers(),
        json: async () => ({
          model: 'gpt-test-2026',
          choices: [{ message: { content: '你好' } }],
          usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15, prompt_tokens_details: { cached_tokens: 4 } },
        }),
      }
    }
    try {
      const settings = () => ({ baseUrl: 'https://api.example.com/v1', textModel: 'gpt-test', imageModel: 'img-test' })
      const ai = aiClient(settings, async () => ({ apiKey: 'test-key' }), async () => ({ url: '/media/test' }), async () => 'data:image/png;base64,AA==', recorder(store))
      assert.equal(await ai.text('hello', false, { stage: '单元测试' }), '你好')
      const saved = await ai.image('cat', { stage: '单元测试图像', persist: async () => ({ url: '/media/cat.png' }) })
      assert.equal(saved.url, '/media/cat.png')
      await assert.rejects(() => ai.text('fail', false, { stage: '单元测试' }))

      const overview = buildAiUsageOverview(store, { range: 'all' })
      assert.equal(overview.summary.total_calls, 3)
      assert.equal(overview.summary.failed_calls, 1)
      assert.equal(overview.summary.total_tokens, 15 + 50)
      assert.equal(overview.summary.cached_tokens, 4)
      const textStage = overview.stages.find((item) => item.stage === '单元测试')
      assert.equal(textStage.calls, 2)
      assert.equal(textStage.failed_calls, 1)
      assert.equal(overview.stages.find((item) => item.stage === '单元测试图像').total_tokens, 50)
      assert.equal(overview.models.find((item) => item.model === 'gpt-test-2026').total_tokens, 15)
      assert.equal(overview.models.find((item) => item.model === 'img-test').total_tokens, 50)
      const imageRow = overview.recent.find((item) => item.kind === 'image')
      assert.equal(imageRow.units, 1)
      assert.equal(imageRow.unit, 'image')
      assert.equal(imageRow.priced, false)
    } finally {
      global.fetch = originalFetch
    }
  })
})

test('aiClient sends reusable instructions as a system message for prompt caching', async () => {
  const originalFetch = global.fetch
  const bodies = []
  global.fetch = async (url, options) => {
    bodies.push(JSON.parse(options.body))
    return {
      ok: true, status: 200, headers: new Headers(),
      json: async () => ({
        model: 'gpt-test',
        choices: [{ message: { content: '好' } }],
        usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
      }),
    }
  }
  try {
    const settings = () => ({ baseUrl: 'https://api.example.com/v1', textModel: 'gpt-test' })
    const ai = aiClient(settings, async () => ({ apiKey: 'test-key' }), async () => ({ url: '/media/test' }), async () => 'data:image/png;base64,AA==')
    await ai.textWithUsage('动态内容 A', true, { system: '固定前缀', stage: '单元测试' })
    await ai.visionWithUsage('动态内容 B', [{ id: 'img1', label: '参考', dataUrl: 'data:image/png;base64,AA==' }], true, {}, { system: '固定前缀', stage: '单元测试' })
    assert.equal(bodies.length, 2)
    assert.deepEqual(bodies[0].messages.map((message) => message.role), ['system', 'user'])
    assert.equal(bodies[0].messages[0].content, '固定前缀')
    assert.equal(bodies[0].messages[1].content, '动态内容 A')
    assert.deepEqual(bodies[1].messages.map((message) => message.role), ['system', 'user'])
    assert.equal(bodies[1].messages[1].content[0].text, '动态内容 B')
  } finally {
    global.fetch = originalFetch
  }
})

test('estimates cost from built-in pricing with token, image and video units', async () => {
  const catalog = pricingCatalog()
  assert.ok(catalog.providers.length >= 8)
  assert.ok(catalog.updated_at)
  assert.equal(findModelPrice('doubao-seedance-2-0-260128').id, 'doubao-seedance-2-0')
  assert.equal(findModelPrice('openai/gpt-5.4-2026-03-05').id, 'gpt-5.4')

  await withTempStore((store) => {
    const now = new Date(2026, 11, 20, 14, 30, 0)
    const time = new Date(2026, 11, 20, 10, 0, 0).toISOString()
    recordAiUsage(store, {
      time, stage: '剧本生成', kind: 'text', model: 'gpt-5.4',
      usage: { prompt_tokens: 1000000, completion_tokens: 100000, total_tokens: 1100000, prompt_tokens_details: { cached_tokens: 200000 } },
    })
    recordAiUsage(store, { time, stage: '分镜图生成', kind: 'image', model: 'gpt-image-1', units: 1, unit: 'image' })
    recordAiUsage(store, { time, stage: '视频生成', kind: 'video', model: 'doubao-seedance-2-0-260128', units: 5, unit: 'second' })
    recordAiUsage(store, { time, stage: '本地生图', kind: 'image', model: 'sdxl-base', units: 1, unit: 'image' })
    recordAiUsage(store, { time, stage: '未知模型', kind: 'text', model: 'mystery-model-1', usage: { input_tokens: 500, output_tokens: 200 } })

    const overview = buildAiUsageOverview(store, { range: 'all', now })
    assert.equal(overview.summary.unpriced_calls, 1)
    assert.equal(overview.summary.cost_cny, 25.56 + 0.288 + 5)
    assert.equal(overview.summary.today_cost_cny, 25.56 + 0.288 + 5)
    assert.equal(overview.models.find((item) => item.model === 'gpt-5.4').cost_cny, 25.56)
    assert.equal(overview.models.find((item) => item.model === 'doubao-seedance-2-0-260128').cost_cny, 5)
    assert.equal(overview.models.find((item) => item.model === 'sdxl-base').cost_cny, 0)
    assert.equal(overview.models.find((item) => item.model === 'mystery-model-1').unpriced_calls, 1)
    assert.equal(overview.trend.reduce((sum, bucket) => sum + bucket.cost_cny, 0).toFixed(3), (25.56 + 0.288 + 5).toFixed(3))
    const videoRow = overview.recent.find((item) => item.kind === 'video')
    assert.equal(videoRow.units, 5)
    assert.equal(videoRow.cost_cny, 5)
    assert.equal(estimateUsageCost({ ok: 0, kind: 'text', model: 'gpt-5.4' }).cost_cny, 0)
  })
})

test('local server exposes AI usage overview endpoint', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-ai-usage-route-'))
  const srv = await startServer({ directory: dir, staticDirectory: dir, port: 0 })
  try {
    const response = await fetch(`${srv.origin}/api/story/ai-usage/overview?range=7d`)
    assert.equal(response.status, 200)
    const overview = await response.json()
    assert.equal(overview.range, '7d')
    assert.equal(overview.granularity, 'day')
    assert.equal(overview.summary.total_calls, 0)
    assert.equal(overview.trend.length, 7)
    assert.deepEqual(overview.models, [])
    assert.deepEqual(overview.stages, [])
    assert.deepEqual(overview.recent, [])
  } finally {
    await srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
