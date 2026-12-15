import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const {
  tools,
  availableToolEntries,
  estimateTokens,
  contextWindowFor,
  normalizeShotNumber,
} = require('../desktop/creative-agent/tools.cjs')
const { buildTurnPromptParts } = require('../desktop/creative-agent/prompt.cjs')

test('availableToolEntries filters strictly by workspace capability state', () => {
  const emptyKeys = new Set(availableToolEntries({ hasEpisode: false, hasSegments: false }).map(([k]) => k))
  assert.ok(emptyKeys.has('list_projects'))
  assert.ok(emptyKeys.has('create_story'))
  assert.ok(!emptyKeys.has('apply_script'))
  assert.ok(!emptyKeys.has('produce_film'))

  const epOnlyKeys = new Set(availableToolEntries({ hasEpisode: true, hasSegments: false }).map(([k]) => k))
  assert.ok(epOnlyKeys.has('apply_script'))
  assert.ok(epOnlyKeys.has('storyboard'))
  assert.ok(!epOnlyKeys.has('insert_shots'))
  assert.ok(!epOnlyKeys.has('stage3d'))

  const fullKeys = new Set(availableToolEntries({ hasEpisode: true, hasSegments: true }).map(([k]) => k))
  assert.ok(fullKeys.has('produce_film'))
  assert.ok(fullKeys.has('stage3d'))
  assert.ok(fullKeys.has('insert_shots'))
  assert.ok(!fullKeys.has('storyboard'))
  assert.ok(Object.keys(tools).length >= 25)
})

test('buildTurnPromptParts keeps staticPrefix byte-identical across turns for KV prompt caching', () => {
  const baseContext = {
    episode: { id: 'ep-1', segments: [{ id: 'seg-1' }], project: { ai_writer_instruction: '偏写实' } },
    selectedCharacters: [],
    research: null,
    summary: { project: '测试片A', shot: '1-1' },
  }

  const turn1 = buildTurnPromptParts({
    context: baseContext,
    options: { models: [{ model_name: 'model-a', display_name: 'A', resolutions: ['720p'] }] },
    durations: [4, 6, 8],
    actionLimit: 3,
    autoConfirm: false,
    memory: { text: '' },
    history: [{ role: 'user', text: '第一轮消息' }],
    attachments: [],
    rawAttachmentIds: [],
    visualImages: [],
    text: '帮我看一下第一镜',
  })

  const turn2 = buildTurnPromptParts({
    context: {
      ...baseContext,
      selectedCharacters: [{ id: 'actor1' }],
      episode: { id: 'ep-1', segments: [{ id: 'seg-1' }, { id: 'seg-2' }], project: { ai_writer_instruction: '改为悬疑' } },
      summary: { project: '测试片A', shot: '1-2' },
    },
    options: { models: [{ model_name: 'model-b', display_name: 'B', resolutions: ['1080p'] }] },
    durations: [5, 10],
    actionLimit: 6,
    autoConfirm: true,
    memory: { text: '历史摘要内容' },
    history: [{ role: 'user', text: '第一轮消息' }, { role: 'assistant', text: '已分析' }],
    attachments: [],
    rawAttachmentIds: [],
    visualImages: [],
    text: '把第二镜改成中近景缓推',
  })

  assert.equal(turn1.staticPrefix, turn2.staticPrefix, 'Static prefix must remain byte-identical across turns')
  assert.match(turn2.dynamicSuffix, /selectedCharacters/)
  assert.match(turn2.dynamicSuffix, /本轮已选择全部确认/)
  assert.notEqual(turn1.dynamicSuffix, turn2.dynamicSuffix)
  assert.equal(turn1.prompt, `${turn1.staticPrefix}\n${turn1.dynamicSuffix}`)
  assert.match(turn2.dynamicSuffix, /把第二镜改成中近景缓推/)
  assert.match(turn2.dynamicSuffix, /model-b/)
  assert.doesNotMatch(turn1.staticPrefix, /model-a/)
  assert.doesNotMatch(turn1.staticPrefix, /帮我看一下第一镜/)
})

test('token estimation, context window lookup, and shot number normalization behave consistently', () => {
  assert.ok(estimateTokens('你好世界') > 0)
  assert.equal(contextWindowFor('claude-opus-4'), 200000)
  assert.equal(contextWindowFor('gemini-2.5-pro'), 1000000)
  assert.equal(normalizeShotNumber(' 1 — 3 '), '1-3')
})

test('planner cache counts only reported hits, including zero and lookup calls', async () => {
  const { cacheUsage } = await import('../desktop/creative-agent/cache-usage.cjs')
  assert.equal(cacheUsage([{ prompt_tokens: 800 }]), undefined)
  assert.deepEqual(cacheUsage([
    { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } },
    { prompt_tokens: 300, prompt_cache_hit_tokens: 220 },
    { prompt_tokens: 50, prompt_cache_hit_tokens: 60 },
    null,
  ]), { requests: 2, totalRequests: 4, inputTokens: 400, cachedTokens: 220 })
})

test('workspace catalog keeps cross-editor tools discoverable and discloses details once per turn', () => {
  const { guidance } = require('../desktop/stage/assistant.cjs')
  const make = step => buildTurnPromptParts({
    context:{step, episode:{segments:[{}]}, summary:{}}, options:{models:[]}, durations:[],
    history:[], attachments:[], rawAttachmentIds:[], visualImages:[], text:'', actionLimit:1,
  })
  const shots = make('shots')
  assert.ok(shots.staticPrefix.includes('stage3d') && !shots.staticPrefix.includes(guidance))
  assert.equal(shots.toolDetails(['unknown', 'video']), '')
  assert.ok(shots.toolDetails(['stage3d']).includes(guidance))
  assert.equal(shots.toolDetails(['stage3d']), '')
  assert.ok(make('stage3d').staticPrefix.includes(guidance))
  assert.ok(make('shots').toolDetails(['stage3d']).includes(guidance))
})
