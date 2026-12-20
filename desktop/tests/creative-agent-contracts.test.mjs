import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { Store } = require('../desktop/store.cjs')
const { Domain } = require('../desktop/domain.cjs')
const { createSourceResolver } = require('../desktop/creative-agent/source-resolver.cjs')
const { createActionBuilder } = require('../desktop/creative-agent/action-builder.cjs')
const { createExecutor } = require('../desktop/creative-agent/executor.cjs')

const failure = (message, status = 400) => Object.assign(new Error(message), { status })

function createTestEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'framemark-agent-contract-'))
  const store = new Store(dir)
  const domain = new Domain(store)
  const episode = domain.createProject({ title: '契约测试短剧', aspectRatio: '16:9' })
  domain.saveScript(episode.id, { content: '第一场 室内 日\n小明推门而入。' })
  const job = domain.analyze(episode.id, { content: '第一场 室内 日\n小明推门而入。' })
  assert.equal(job.status, 'DONE')
  const fullEpisode = domain.episode(episode.id)
  const labels = new Map(fullEpisode.segments.map((seg, idx) => [seg.id, String(idx + 1)]))
  const byNumber = new Map(fullEpisode.segments.map((seg, idx) => [String(idx + 1), seg]))
  return { dir, store, domain, episode: fullEpisode, labels, byNumber }
}

test('createSourceResolver resolves shots, validates prompts/durations, and extracts message scripts', () => {
  const env = createTestEnv()
  try {
    const resolver = createSourceResolver({
      store: env.store,
      imageAsset: id => env.store.get(id),
      readableImage: item => Boolean(item?.url),
      failure,
    })
    const context = {
      episode: env.episode,
      shot: env.episode.segments[0],
      labels: env.labels,
      byNumber: env.byNumber,
    }
    assert.equal(resolver.resolveShot('', context)?.id, env.episode.segments[0].id)
    assert.equal(resolver.resolveShot('1', context)?.id, env.episode.segments[0].id)
    assert.equal(resolver.validateStoryboardPrompt('  特写：推门动作  ', '镜头 1'), '特写：推门动作')
    assert.throws(() => resolver.validateStoryboardPrompt('   ', '镜头 1'), err => err.storyboardDraft === true && err.status === 422)
    assert.equal(resolver.promptDuration(8, env.episode.segments[0], '1'), 8)
    assert.throws(() => resolver.promptDuration(45, env.episode.segments[0], '1'), err => err.storyboardDraft === true)

    const extracted = resolver.submittedScript(
      { scriptSource: 'message', scriptStart: '【剧本开始】', scriptEnd: '【剧本结束】' },
      '请保存下面剧本：【剧本开始】夜雨落街头【剧本结束】谢谢',
    )
    assert.equal(extracted, '【剧本开始】夜雨落街头【剧本结束】')
  } finally {
    env.store.close()
    rmSync(env.dir, { recursive: true, force: true })
  }
})

test('createActionBuilder + createExecutor plan, execute, and rollback set_project_aspect_ratio & apply_script', async () => {
  const env = createTestEnv()
  try {
    const resolver = createSourceResolver({
      store: env.store,
      imageAsset: id => env.store.get(id),
      readableImage: item => Boolean(item?.url),
      failure,
    })
    const { actionFor } = createActionBuilder({
      store: env.store,
      domain: env.domain,
      videoModels: () => ({ models: [], default_model: '', default_resolution: '720p' }),
      failure,
      shotReferenceLabel: () => '参考图',
      ...resolver,
    })
    const { execute, revertAction } = createExecutor({
      store: env.store,
      domain: env.domain,
      ai: {},
      invoke: async () => ({}),
      job: () => ({ id: 'noop' }),
      failure,
      imageAsset: id => env.store.get(id),
      imageInput: async x => x,
      saveCover: async () => ({}),
      projectStyle: () => '',
      videoModels: () => ({ models: [], default_model: '', default_resolution: '720p' }),
      generateVideo: async () => ({ id: 'v1' }),
      filmProduction: { start: () => ({ id: 'p1' }) },
      inspectShotAppearance: async () => ({}),
      editFilmSubtitles: async () => ({ id: 's1' }),
    })

    const context = {
      episode: env.episode,
      shot: env.episode.segments[0],
      labels: env.labels,
      byNumber: env.byNumber,
      continuations: new Map(),
      castByName: new Map(),
      draft: '',
    }

    const ratioAction = await actionFor({ tool: 'set_project_aspect_ratio', ratio: '9:16' }, context, [], null, [5, 8], [], '改成竖屏')
    assert.equal(ratioAction.status, 'PROPOSED')
    assert.equal(ratioAction.ratio, '9:16')
    assert.equal(ratioAction.previousRatio, '16:9')

    const ratioRes = await execute(ratioAction, () => {})
    assert.equal(ratioRes.result.aspectRatio, '9:16')
    assert.equal(env.domain.project(env.episode.project_id).aspect_ratio, '9:16')

    const scriptAction = await actionFor(
      { tool: 'apply_script', text: '新版剧本正文：霓虹闪烁。', splitStoryboard: false },
      context, [], null, [5, 8], [], '保存剧本',
    )
    assert.equal(scriptAction.tool, 'apply_script')
    const scriptRes = await execute(scriptAction, () => {})
    assert.equal(env.domain.episode(env.episode.id).script, '新版剧本正文：霓虹闪烁。')

    revertAction({ ...scriptAction, rollback: scriptRes.rollback }, {})
    assert.equal(env.domain.episode(env.episode.id).script, env.episode.script)
  } finally {
    env.store.close()
    rmSync(env.dir, { recursive: true, force: true })
  }
})

test('Video follows the same reply’s applied prompt and still rejects an intervening edit', async () => {
  const { createDecisionHandler } = require('../desktop/creative-agent/decision-handler.cjs')
  const { dir, store, domain, episode } = createTestEnv()
  try {
    const shot = episode.segments[0]
    const base = { episodeId: episode.id, segmentId: shot.id, shotNumber: '1-1', status: 'PROPOSED',
      promptBefore: shot.video_prompt || '', framingBefore: shot.framing || '' }
    const prompt = { ...base, id: 'edit', tool: 'apply_shot_prompt', text: '废墟中亮起手电。', framing: '近景',
      durationBefore: shot.duration_seconds, duration: 7 }
    const video = { ...base, id: 'video', tool: 'video', text: '手电照亮碎砖。', attachmentId: 'ref', duration: 7 }
    const kind = 'creative-agent-chat'
    const chat = store.put(kind, { messages: [{ role: 'assistant', actions: [prompt, video, { ...video, id: 'later' }] }] })
    const submitted = []
    const { execute } = createExecutor({
      store, domain, failure, imageAsset: id => ({ id }),
      videoModels: () => ({ default_model: 'test', models: [{ model_name: 'test', duration_seconds: [7] }] }),
      generateVideo: async (_, data) => { submitted.push(data); return { id: 'take' } },
    })
    const { decide } = createDecisionHandler({ kind, store, domain, failure, execute, executing: new Set(),
      visibleAction: action => action, visibleChat: value => value })
    await decide(chat.id, 'edit', 'confirm')
    const done = await decide(chat.id, 'video', 'confirm')
    assert.equal(done.messages[0].actions[1].task?.id, 'take')
    assert.equal(submitted[0].customReferenceAssetId, 'ref')
    assert.equal(submitted[0].prompt, video.text)
    domain.saveSegment(shot.id, { videoPrompt: '手动换回洞穴。' })
    const blocked = await decide(chat.id, 'later', 'confirm')
    assert.match(blocked.messages[0].actions[2].error, /工作区内容已更新/)
    assert.equal(submitted.length, 1)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Planner keeps the selected shot and can retrieve omitted draft text, subtitles and distant shots', () => {
  const { projectResearch } = require('../desktop/agent-project-research.cjs')
  const { workspaceForPrompt } = require('../desktop/creative-agent/context-budget.cjs')
  const { plannerUsage } = require('../desktop/creative-agent/cache-usage.cjs')
  const { dir, store, episode } = createTestEnv()
  try {
    const shots = Array.from({length:60}, (_,i)=>({number:'1-'+(i+1),prompt:'镜头内容'.repeat(70)}))
    const cues = Array.from({length:170}, (_,i)=>({number:i+1,text:'第'+(i+1)+'句'}))
    const scriptDraft = '未保存剧本'.repeat(1000) + '尾声'
    const research = projectResearch({store,episode,chat:{messages:[]},scriptDraft,cues,readable:()=>false})
    const currentShot = {...shots[56],prompt:'当前未保存的镜头'}
    const summary = {script:scriptDraft,shots,currentShot,filmSubtitles:{cues,count:cues.length}}
    const view = workspaceForPrompt({episode:{...episode,segments:shots},research,summary})
    assert.deepEqual(view.shots.map(row=>row.number),['1-55','1-56','1-58','1-59'])
    assert.equal(view.currentShot.prompt,currentShot.prompt)
    assert.equal(view.shotCount,60)
    assert.equal(summary.filmSubtitles.cues.length,170)
    assert.ok(JSON.stringify(view).length < JSON.stringify(summary).length / 4)
    assert.equal(research.read([view.scriptLookup.id])[0].text,scriptDraft)
    assert.equal(research.search({kinds:['subtitle'],terms:['第169句']}).items[0].source.number,169)
    assert.ok(research.read([episode.segments[0].id])[0].text.includes('推门'))
    assert.deepEqual(plannerUsage([{prompt_tokens:110},null,{input_tokens:90}]),
      {requests:2,totalRequests:3,inputTokens:200})
  } finally {
    store.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

test('project research scopes old message/action references and indexes without global lists', () => {
  const {projectResearch} = require('../desktop/agent-project-research.cjs')
  const {researchReads} = require('../desktop/project-research-reads.cjs')
  const {dir, store, episode} = createTestEnv()
  try {
    const target = episode.id
    const project_id = episode.project_id
    const scene = store.put('scene',{name:'雨窗',project_id})
    const version = store.put('scene-version',{scene_id:scene.id,status:'LOCKED',prompt:'蓝光'},scene.id)
    const local = store.put('media',{frame_library:{project_id,title:'雨窗'},mime_type:'image/png',url:'local'})
    const history = store.put('creative-agent-chat',{messages:[
      {role:'user',id:'u',text:'项目内'},
      {role:'assistant',id:'a',text:'已撤销',actions:[{result:{episodeId:target},task:{kind:'job',id:'j'},status:'CANCELLED'}]},
      {role:'user',id:'orphan',text:'无归属'},
    ]})
    store.transaction(() => {
      for (let i=0;i<160;i++) {
        const foreign = store.put('scene',{name:'雨窗', project_id:'other'})
        store.put('scene-version',{scene_id:foreign.id,status:'LOCKED'},foreign.id)
        store.put('media',{frame_library:{project_id:'other',title:'雨窗'},mime_type:'image/png',url:'foreign'+i})
        store.put('creative-agent-chat',{messages:[{role:'user',workspace:{episodeId:'other'}}]})
      }
    })
    const list = store.list.bind(store)
    store.list = (kind, parent) => {
      if (!parent) assert.fail('unexpected global list: '+kind)
      return list(kind,parent)
    }
    const build = () => projectResearch({store,episode,chat:{messages:[]},readable:()=>true})
    const research = build()
    assert.deepEqual([...research.images.keys()],[local.id])
    assert.deepEqual(research.search({kinds:['scene']}).items.map(row=>row.id),[version.id])
    assert.deepEqual(research.search({kinds:['memory']}).items.map(row=>row.id),['u'])
    assert.equal(researchReads(store).jobs('j')[0].id,history.id)
    store.put('creative-agent-chat',{...history,messages:[{role:'user',id:'edit',workspace:{episodeId:target},text:'修改'}]})
    assert.deepEqual(researchReads(store).jobs('j'),[])
    assert.equal(build().read(['edit'])[0].text,'修改')
    store.delete(history.id)
    assert.equal(build().search({kinds:['memory']}).total,0)
  } finally { store.close(); rmSync(dir,{recursive:true,force:true}) }
})

test('单镜区分剧本要求、导演调度与实拍穿帮', () => {
  const { continuityVerdict } = require('../desktop/shot-continuity-review.cjs')
  const evidence = {script:'右侧角色攥住左侧角色的手。', request:'做视频', frames:['A1','B1','B2']}
  const finding = {status:'mismatch', note:'需核对', at:'B2'}
  const review = fields => continuityVerdict({...finding, ...fields}, evidence).status
  assert.equal(review({basis:'story', quote:'伸出右手'}), 'uncertain')
  assert.equal(review({basis:'story', quote:'攥住左侧角色的手'}), 'mismatch')
  assert.equal(review({basis:'break', before:'B2'}), 'uncertain')
  assert.equal(review({basis:'break', before:'A1'}), 'mismatch')
  assert.equal(review({basis:'defect', note:'两只手腕都接蓝袖'}), 'mismatch')
})

test('助手单镜仅本地明确穿帮自动返修一次，通过后才采用且不覆盖中途换版', async () => {
  const {modelName} = require('../desktop/local-h3.cjs')
  const { finishReview } = require('../desktop/agent-video-review.cjs')
  const { createDecisionHandler } = require('../desktop/creative-agent/decision-handler.cjs')
  for (const final of ['consistent', 'mismatch', 'uncertain', 'changed', 'cloud', 'edit']) {
    const paid = final === 'cloud' || final === 'edit'
    const model = paid ? 'vgenv-base' : modelName
    const { dir, store, domain, episode } = createTestEnv()
    try {
      const segmentId = episode.segments[0].id
      const current = () => store.get(segmentId).current_video_id
      const kind = 'creative-agent-chat'
      const take = (id, context) => store.put('video', {
        id, segment_id:segmentId, episode_id:episode.id, status:'SUCCEEDED', output_url:'/media/' + id + '.mp4',
        model_name:model, billing_mode:paid ? (final === 'edit' ? 'LOCAL' : 'BYOK') : 'LOCAL_H3',
        agent_review:{ ...context, baseId:current() || null, changedAt:store.get(segmentId).updated_at },
        continuity_review:{ status:'pending' },
      }, segmentId)
      store.put('video', { id:'base', segment_id:segmentId, status:'SUCCEEDED', output_url:'/media/base.mp4' }, segmentId)
      domain.saveSegment(segmentId, { currentVideoId:'base' })
      const draft = take('draft', { chatId:'chat', actionId:'a' })
      const action = { id:'a', tool:'video', modelName:model, status:'RUNNING', episodeId:episode.id, segmentId, task:{ kind:'video', id:draft.id } }
      store.put(kind, { id:'chat', messages:[{ actions:[action] }] })
      let count = 0
      const { decide } = createDecisionHandler({
        kind, store, domain, failure, executing:new Set(), visibleAction:a => a, visibleChat:c => c,
        execute:async input => {
          count++
          assert.equal(input.reviewContext.repairOf, 'draft')
          assert.ok(input.inputRevision.includes('错袖'))
          return { task:{ kind:'video', id:take('repair', input.reviewContext).id } }
        },
      })
      const review = (video, status) => finishReview({
        store, domain, video, result:{ status, note:'错袖', basis:'defect', at:'B2', revision:'按定装修正袖子' }, isClosing:() => false,
        repairVideo:(chat, id, token) => decide(chat, id, 'repair', token),
      })
      await review(draft, 'mismatch')
      if (paid) {
        assert.equal(count, 0)
        assert.equal(current(), 'base')
        assert.equal(store.get('draft').agent_review.state, 'held')
        await assert.rejects(decide('chat','a','repair','draft'), /待返修版本已改变/)
        assert.equal(count, 0)
        continue
      }
      assert.equal(store.get('draft').agent_review.state, 'replaced')
      assert.equal(current(), 'base')
      if (final === 'changed') domain.saveSegment(segmentId, { currentVideoId:'draft' })
      await review(store.get('repair'), final === 'changed' ? 'consistent' : final)
      assert.equal(count, 1)
      assert.equal(current(), final === 'consistent' ? 'repair' : final === 'changed' ? 'draft' : 'base')
      assert.equal(store.get('repair').agent_review.state, final === 'consistent' ? 'accepted' : 'held')
    } finally { store.close(); rmSync(dir,{recursive:true,force:true}) }
  }
})
