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
  assert.equal(review({basis:'break', before:'B2', at:'B1'}), 'uncertain')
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

test('removing and retiming shots uses the original numbers, a single preview and a restorable snapshot', async () => {
  const { dir, store, domain, episode } = createTestEnv()
  try {
    const { shotNumbers } = require('../desktop/shot-numbers.mjs')
    const { restoreRevision } = require('../desktop/revisions.cjs')
    const { filmContinuation } = require('../desktop/agent-film-production.cjs')
    const first = episode.segments[0]
    const extra = domain.insertShots(episode.id, first.id, [
      { text: '回望。', duration: 4 }, { text: '离开。', duration: 6 },
    ], episode.segments.map(s => s.id))
    const take = store.put('video', { output_url: '/media/selected.mp4', segment_id: extra[0], status: 'SUCCEEDED' }, extra[0])
    domain.saveSegment(extra[0], { currentVideoId: take.id })
    const before = domain.episode(episode.id)
    const labels = shotNumbers(before.segments)
    const byNumber = new Map(before.segments.map(s => [labels.get(s.id),s]))
    const deps = { store, domain, failure }
    const { actionFor } = createActionBuilder({ ...deps, ...createSourceResolver(deps) })
    const { execute } = createExecutor(deps)
    const plan = remove => actionFor({ tool:'remove_shots', remove,
      updates:[{shot:'1-2',duration:5,text:'回望，眼眶泛红。'}] }, {episode:before,labels,byNumber}, [], '', [], [], '')
    await assert.rejects(plan(['1-2']), { status: 422 })
    const proposal = await plan(['1-3'])
    assert.ok(store.get(extra[1]))
    await execute(proposal, () => {})
    const after = domain.episode(episode.id)
    assert.deepEqual(after.segments.map(s => s.id), [first.id, extra[0]])
    assert.equal(after.segments[1].duration_seconds, 5)
    assert.equal(after.segments[1].current_video_id, take.id)
    assert.deepEqual(filmContinuation(after,labels,[{...proposal,status:'DONE'}]).changed, ['1-2'])
    await assert.rejects(execute(proposal, () => {}), {status:409})
    const saved = store.list('revision',episode.id).find(r => r.label === '移除分镜前')
    restoreRevision(deps,after,saved,store.get('workbench-'+episode.id)?.revision || 0)
    assert.deepEqual(domain.episode(episode.id).segments.map(s => [s.id,s.duration_seconds]),
      before.segments.map(s => [s.id,s.duration_seconds]))
  } finally {
    store.close()
    rmSync(dir, {recursive:true,force:true})
  }
})

test('Confirmed single-shot retry submits once with references and review gate, without a writer or preflight', async () => {
  const {createVideoOrchestrator} = require('../desktop/services/video-orchestrator.cjs')
  const {shotVideoInputs} = require('../desktop/creative-agent/tools.cjs')
  const {dir, store, domain, episode} = createTestEnv()
  try {
    const shot = episode.segments[0]
    const refs = shotVideoInputs({...shot,segment_index:4}, {
      continuityMode:'REFERENCE',previousFrameAssetIds:['a','b'],
      previousFrames:[{id:'a',sourceSegmentId:'s1',sourceSegmentIndex:1},{id:'b',sourceSegmentId:'s3',sourceSegmentIndex:3}],
    }, true, 'vgenv')
    assert.deepEqual(refs.previousFrameAssetIds,['a'])
    let submits = 0
    const service = createVideoOrchestrator({store,domain,failure,settings:()=>({}),vault:{load:async()=>({vgenvApiKey:'test'})},
      videoPending:v=>v.status==='PENDING',
      generateCloudVideo:(segment,data,quick,prompt,model,meta)=>{
        submits++
        assert.equal(prompt,'三人同桌。')
        assert.deepEqual(data.previousFrameAssetIds,['a'])
        assert.equal(meta.agent_review.actionId,'card')
        assert.equal(meta.shot_preflight,undefined)
        return store.put('video',{...meta,segment_id:segment.id,status:'PENDING'},segment.id)
      }})
    const data = {...refs,modelName:'vgenv-base',directed:true,prompt:'三人同桌。',sourcePrompt:'三人同桌。',
      reviewContext:{actionId:'card',chatId:'chat'},instruction:'旧版检查意见'}
    await assert.rejects(service.generateAgentVideo(shot.id,{...data,sourcePrompt:'@不存在的角色'},false), /未绑定/)
    for (let i=0;i<2;i++) await service.generateAgentVideo(shot.id,data,false,undefined,'card')
    assert.equal(submits,1)
  } finally {
    store.close()
    rmSync(dir, {recursive:true,force:true})
  }
})

test('A shot inspection uses the selected take and a progress-only response cannot finish the turn', async () => {
  const { creativeAgent } = require('../desktop/creative-agent.cjs')
  const { dir, store, domain, episode } = createTestEnv()
  try {
    const shot = episode.segments[0]
    const context = {episodeId:episode.id, segmentId:shot.id, step:'shots'}
    const v = store.put('video',{segment_id:shot.id,version_no:3,status:'SUCCEEDED',output_url:'/media/3.mp4'},shot.id)
    domain.saveSegment(shot.id,{currentVideoId:v.id})
    const plans = [
      {reply:'我先看看实拍。',replyType:'answer',actions:[]},
      {actions:[{tool:'inspect_shot_appearance'}]},
      {replyType:'answer',final:true,reply:'当前采用 V3。'},
    ]
    const agent = creativeAgent({store,domain,directory:dir,failure,projectStyle:()=>'',
      videoModels:()=>({models:[]}),readFilmSubtitles:async()=>null,
      ai:{textWithUsage:async (request,json,options)=>{
        assert.ok(options.system.includes('inspect_shot_appearance 审看镜头'))
        return JSON.stringify(plans.shift())
      }}})
    const chat = agent.create(context)
    const inspect = (await agent.turn(chat.id,{context,text:'这个镜头有问题，你看看'})).messages.at(-1)
    assert.deepEqual(inspect.actions.map(a=>[a.tool,a.status,a.sourceVersion]),[['inspect_shot_appearance','PROPOSED',3]])
    const info = (await agent.turn(chat.id,{context,text:'当前用哪一版？'})).messages.at(-1)
    assert.equal(info.text,'当前采用 V3。')
    assert.equal(domain.episode(episode.id).segments[0].current_video_id,v.id)
  } finally {store.close(); rmSync(dir,{recursive:true,force:true})}
})

test('Project ratio and storyboard share one preview, a single confirmation and rollback on conflict', async () => {
  const { creativeAgent } = require('../desktop/creative-agent.cjs')
  const { dir, store, domain, episode } = createTestEnv()
  try {
    const context = { episodeId:episode.id, step:'shots' }
    const heading = episode.script.split('\n')[0]
    const wbId = 'workbench-' + episode.id
    store.put('workbench', {id:wbId, revision:1, data:{film:{ratio:'16:9', clips:[]}}}, episode.id)
    const plans = [
      [{tool:'set_project_aspect_ratio', ratio:'9:16'}, {
        tool:'revise_scene', scene:1, shotCount:1, targetSeconds:8,
        script:{start:heading, until:null, heading},
        shots:[{shot:'1-1', duration:8, text:'门开了，四人变成手办。', scriptText:'四人藏上办公桌。'}],
      }],
      [{tool:'rewrite_shot_prompts', projectRatio:'16:9', firstShot:'1-1', lastShot:'end',
        shots:[{shot:'1-1', text:'横屏广角，房门打开。', duration:null}]}],
    ]
    let calls = 0
    const agent = creativeAgent({store, domain, directory:dir, failure, projectStyle:() => '',
      videoModels:() => ({models:[]}), readFilmSubtitles:async () => null,
      ai:{textWithUsage:async () => JSON.stringify({actions:plans[calls++]})}})
    const {id} = agent.create(context)
    const preview = (await agent.turn(id, {text:'调整画幅和结局', context})).messages.at(-1)
    assert.equal(calls, 1)
    assert.equal(preview.actions.length, 1)
    assert.equal(preview.actions[0].aspectRatio, '9:16')
    assert.equal(domain.episode(episode.id).project.aspect_ratio, '16:9')
    assert.equal(domain.episode(episode.id).script, episode.script)
    const done = await agent.decide(id, preview.actions[0].id, 'confirm')
    assert.equal(done.messages.at(-1).actions[0].status, 'DONE')
    assert.equal(store.get(wbId).data.film.ratio, '9:16')
    assert.ok(domain.episode(episode.id).script.includes('办公桌'))
    const next = (await agent.turn(id, {text:'改回横屏并调整提示词', context})).messages.at(-1)
    assert.equal(next.actions[0].aspectRatio, '16:9')
    domain.saveProjectAspectRatio(episode.project_id, '1:1', '9:16')
    const failed = await agent.decide(id, next.actions[0].id, 'confirm')
    assert.equal(failed.messages.at(-1).actions[0].status, 'FAILED')
    assert.equal(domain.episode(episode.id).segments[0].video_prompt, '门开了，四人变成手办。')
    assert.equal(store.get(wbId).data.film.ratio, '1:1')
  } finally {
    store.close()
    rmSync(dir, { recursive:true, force:true })
  }
})

test('Planner combines tool and image reads and keeps cast and other shots during field repair', async () => {
  const { creativeAgent } = require('../desktop/creative-agent.cjs')
  const { dir, store, domain, episode } = createTestEnv()
  try {
    const context = {episodeId:episode.id,step:'shots'}
    const image = store.put('media',{mime_type:'image/png',url:'/media/take.png'})
    const plans = [
      {lookup:{tools:['regroup_shots'],ids:[image.id]}},
      {actions:[{tool:'cast',text:'整理小明的造型'},{tool:'revise_scene',scene:1,shotCount:2,targetSeconds:10,projectRatio:'9:16',shots:[
        {shot:'1-1',duration:6,text:'她忽然回过头。'},{shot:'1-2',duration:0,text:'窗外亮起车灯。'},
      ]}]},
      {shot:'1-2',duration:4,text:'不可覆盖'},
    ]
    const requests = []
    const respond = (prompt,images=[]) => {
      requests.push({prompt, images:images.map(i=>i.id)})
      return Promise.resolve(JSON.stringify(plans.shift()))
    }
    const agent = creativeAgent({store,domain,directory:dir,failure,projectStyle:()=>'',readableImage:()=>true,
      videoModels:()=>({models:[]}),readFilmSubtitles:async()=>null,
      ai:{textWithUsage:prompt=>respond(prompt),visionWithUsage:respond}})
    const {id} = agent.create(context)
    const chat = store.get(id)
    store.put('creative-agent-chat',{...chat,messages:[
      {id:'upload',role:'user',workspace:context,text:'上次附图',attachments:[image]},
      {id:'response',role:'assistant',text:'已查看。'},
    ]})
    const result = await agent.turn(id,{context,text:'看图完善角色和分镜'})
    assert.deepEqual(requests.map(r=>r.images),[[],[image.id],[image.id]])
    assert.ok(requests[1].prompt.includes('splitBefore'))
    assert.ok(requests[2].prompt.includes('仅修复该字段'))
    const [card,cast] = result.messages.at(-1).actions
    assert.equal(cast.text,'整理小明的造型')
    await assert.rejects(agent.decide(id,cast.id,'confirm'), /先确认或取消同组分镜/)
    assert.equal(card.aspectRatio,'9:16')
    assert.deepEqual(card.shots.map(s=>[s.seconds,s.text]),[[6,'她忽然回过头。'],[4,'窗外亮起车灯。']])
  } finally {store.close(); rmSync(dir,{recursive:true,force:true})}
})
