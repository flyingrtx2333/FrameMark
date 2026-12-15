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
