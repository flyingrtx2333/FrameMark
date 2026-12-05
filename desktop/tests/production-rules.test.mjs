import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const require = createRequire(import.meta.url)
const { startServer } = require('../desktop/server.cjs')
const ffmpeg = require('ffmpeg-static')

function testCharacterSheet(background = 255) {
  const width = 384, height = 256
  const pixels = Buffer.alloc(width * height * 3, background)
  for (const x of [44, 172, 300]) {
    for (let y = 32; y < 224; y++) pixels.fill(x / 2, (y * width + x) * 3, (y * width + x + 40) * 3)
  }
  const ppm = Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), pixels])
  return execFileSync(ffmpeg, ['-v','error','-i','pipe:0','-frames:v','1','-threads','1','-c:v','png','-f','image2pipe','pipe:1'], {input:ppm}).toString('base64')
}

const script = '场次1：站台 夜晚\n\n悠斗：雨停了。\n\n澪站在月台上挥手。哥哥拿着两把伞。\n\n澪、哥哥：等一等。'
const characters = [
  {name:'悠斗',aliases:[],description:'黑发学生，深色制服',role:'PROTAGONIST'},
  {name:'澪',aliases:[],description:'白色发带',role:'SUPPORTING'},
  {name:'哥哥',aliases:[],description:'浅色风衣，拿着两把伞',role:'SUPPORTING'},
]
const camera = {
  sceneNumber:1,location:'站台',timeOfDay:'夜晚',seconds:10,framing:'站台侧面中景',
  camera:'固定机位',sound:'雨滴从站台顶棚落下',
}
const shots = [
  {...camera,cast:['悠斗'],opening:'悠斗站在站台柱旁',action:'悠斗抬头看向棚外，低声开口',ending:'悠斗仍望向天空',dialogue:['悠斗：雨停了。']},
  {...camera,cast:['澪','哥哥'],opening:'澪站在哥哥左侧，两把伞握在哥哥手中',action:'澪看到悠斗，抬起右手挥动',ending:'澪右手停在肩旁',dialogue:[]},
  {...camera,cast:['澪','哥哥'],opening:'澪右手停在肩旁，哥哥转向悠斗',action:'澪和哥哥朝镜头左侧同时喊话',ending:'两人的视线停在悠斗的方向',dialogue:['澪、哥哥：等一等。']},
]

test('saved production rules, cast and project style are applied to generation', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'framemark-rules-'))
  const calls = []
  const characterSheet = testCharacterSheet()
  let invalidCharacterSheet
  const provider = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    const form = req.url === '/images/edits'
      ? await new Response(bytes,{headers:{'Content-Type':req.headers['content-type']}}).formData() : null
    const body = form ? { ...Object.fromEntries(form), images: form.getAll('image[]') } : JSON.parse(bytes)
    calls.push({ path: req.url, body })
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/chat/completions') {
      const request=calls.at(-1).body
      let content='整理好的分镜'
      if (request.response_format?.type==='json_object') {
        const prompt = request.messages[0].content
        const reviewed = prompt.includes('补风衣造型') ? [{
          ...characters[0],looks:[
            {name:'校服',description:'悠斗穿黑色校服',shotNumbers:[1]},
            {name:'换装后',description:'悠斗穿浅色风衣',shotNumbers:[2]},
          ],
        }] : characters
        content=JSON.stringify(prompt.includes('你是短剧分镜导演')
          ? {shots:prompt.includes('错误分镜测试') ? shots.slice(0,1) : shots}
          : {script,characters:reviewed})
      }
      res.end(JSON.stringify({ choices: [{ message: { content } }] }))
    } else if (['/images/generations','/images/edits'].includes(req.url)) {
      const sheet = body.prompt.includes('标准角色设定三视图')
      res.end(JSON.stringify({ data: [{ b64_json: sheet ? invalidCharacterSheet || characterSheet : 'eA==' }] }))
    } else {
      res.writeHead(400).end('{}')
    }
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const baseUrl = 'http://127.0.0.1:' + provider.address().port
  let app
  const open = () => startServer({ directory, staticDirectory: directory, ffmpeg })
  const api = async (url, method = 'GET', payload) => {
    const response = await fetch(app.origin + url, {
      method, headers: { Cookie: 'framemark_desktop_session=' + app.secret, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const result = await response.json()
    if (!response.ok) throw Object.assign(new Error(result.detail), { status: response.status })
    return result
  }
  const finish = async initial => {
    for (let i = 0; i < 80; i++) {
      const job = await api('/api/story/jobs/' + initial.id)
      if (['FAILED', 'DONE'].includes(job.status)) return job
      await wait(25)
    }
    throw new Error('生成请求未完成')
  }

  try {
    app = await open()
    const rulesUrl = '/api/local/production-rules'
    const initial = await api(rulesUrl)
    const rules = initial.rules.map(rule => {
      if (rule.id === 'dialogue-performance') return { ...rule, instruction: '店员先停半拍，反问扬调。' }
      if (rule.id === 'dialogue-rhythm') return { ...rule, enabled: false }
      return rule
    })
    rules.push({ id: 'running-exercise', title: '运镜补充', instruction: '视频里用近处橱窗体现视差。',
      stages: ['video'], enabled: true, match: 'keywords', keywords: ['快跑'] })
    await api(rulesUrl, 'PUT', { ...initial, rules })
    await assert.rejects(api(rulesUrl, 'PUT', initial), { status: 409 })
    await api('/api/local/settings', 'PUT', { baseUrl, textModel: 'story-test', imageModel: 'frame-test', videoBaseUrl: baseUrl,
      videoModel: 'video-test', videoBackend: 'ark' })
    await app.close()
    app = await open()
    assert.deepEqual((await api(rulesUrl)).rules, rules)
    const backup = await api('/api/local/backup')
    assert.deepEqual(backup.documents.find(row => row.kind === 'production-rules').body.rules, rules)
    await api('/api/local/restore', 'POST', { backup, confirm: true })

    const result = await api('/api/story/projects', 'POST', { title: '制作规则检查' })
    const episode = '/api/story/episodes/' + result.id
    await api(episode + '/scripts/analyze', 'POST', { content: '场次1：柜台 日\n店员：没有钱？\n\n男生在商场里快跑。' })
    const [dialogue, running] = (await api(episode)).segments
    const written = await finish(await api(episode + '/segments/ai-write', 'POST', { segmentIds: [] }))
    assert.equal(written.status, 'DONE')
    assert.equal(written.result_json.proposals.length, 2)
    const [dialoguePrompt, runningPrompt] = calls.map(call => call.body.messages[0].content)
    assert.match(dialoguePrompt, /店员先停半拍，反问扬调/)
    assert.doesNotMatch(dialoguePrompt, /跑动与跟拍|接话与反应节奏/)
    assert.match(runningPrompt, /跑动与跟拍/)
    assert.doesNotMatch(runningPrompt, /对白情绪与重音|运镜补充/)

    const still = await finish(await api('/api/story/segments/' + dialogue.id + '/regenerate', 'POST'))
    assert.equal(still.status, 'DONE')
    assert.match(calls.at(-1).body.prompt, /起始画面.*制作规则/s)
    assert.match(calls.at(-1).body.prompt, /店员先停半拍/)

    const video = await api('/api/story/segments/' + running.id + '/videos', 'POST', { prompt: running.video_prompt })
    await finish(app.store.list('job', result.id).find(job => job.job_type === 'VIDEO_GENERATE'))
    const actual = calls.at(-1).body.content[0].text
    assert.match(actual, /跑动与跟拍/)
    assert.match(actual, /视频里用近处橱窗体现视差/)
    assert.doesNotMatch(actual, /对白情绪与重音|分镜动作要看得见/)
    assert.equal(app.store.get(video.id).prompt, running.video_prompt)
    assert.equal(app.store.get(video.id).provider_prompt, actual)

    const preset = await api('/api/story/projects', 'POST', {title:'雨后站台', stylePresetKey:'anime-cinematic'})
    assert.equal(preset.project.active_style_version_id,'preset-anime-cinematic-v1')
    const sequel = await api('/api/story/projects', 'POST', {
      title:'雨后站台续作', styleVersionId:preset.project.active_style_version_id,
    })
    const sequelPath = '/api/story/episodes/' + sequel.id
    await api(sequelPath + '/scripts/analyze','POST',{content:'悠斗：雨停了。'})
    const [cast] = (await api(sequelPath)).cast
    const characterJob = await finish(await api(sequelPath + '/cast/' + cast.id + '/generate-character','POST'))
    assert.equal(characterJob.status,'DONE',characterJob.error_message)
    assert.equal(calls.at(-1).body.model,'frame-test')
    assert.equal(calls.at(-1).body.size,'1536x1024')
    assert.match(calls.at(-1).body.prompt,/悠斗/)
    assert.match(calls.at(-1).body.prompt,/左列正面.*90° 侧面.*右列背面.*头脚完整入画/)
    assert.match(calls.at(-1).body.prompt,/纯白 #FFFFFF/)
    assert.match(calls.at(-1).body.prompt,/日系动画电影.*赛璐璐上色/)
    assert.equal((await api(sequelPath)).cast[0].character_version_id,characterJob.result_json.character_version_id)
    const character = (await api(sequelPath)).cast[0]
    assert.ok(character.full_body_url && character.full_body_url !== character.face_url)
    const front = app.store.list('media').find(media=>media.url===character.full_body_url)
    const frontResponse = await fetch(app.origin + front.url, { headers:{ Cookie: 'framemark_desktop_session=' + app.secret } })
    const frontPNG = Buffer.from(await frontResponse.arrayBuffer())
    assert.ok(frontPNG.readUInt32BE(16) < frontPNG.readUInt32BE(20))
    invalidCharacterSheet = testCharacterSheet(90)
    const rejectedSheet = await finish(await api(sequelPath + '/cast/' + cast.id + '/generate-character','POST'))
    invalidCharacterSheet = undefined
    assert.equal(rejectedSheet.status,'FAILED')
    assert.match(rejectedSheet.error_message,/纯白背景/)
    assert.equal((await api(sequelPath)).cast[0].character_version_id,character.character_version_id)

    const oldShot = (await api(sequelPath)).segments[0]
    const created = await finish(await api(sequelPath+'/scripts/generate','POST',{
      brief:'悠斗、澪和哥哥在站台碰面',targetDurationSeconds:30,segmentCount:3,adjustment:'保留原来的月台场景',
    }))
    assert.equal(created.status,'DONE',created.error_message)
    const generated = await api(sequelPath)
    assert.equal(generated.cast.length,3)
    assert.deepEqual(generated.segments[1].characters.map(person=>person.extracted_name).sort(),['哥哥','澪'])
    assert.match(calls.at(-2).body.messages[0].content,/约 30 秒/)
    assert.match(calls.at(-1).body.messages[0].content,/总计 30 秒.*\n.*\n.*景别与机位/)
    assert.match(calls.at(-1).body.messages[0].content,/"name":"悠斗"[^{}]*"hasReference":true/)
    assert.match(calls.at(-1).body.messages[0].content,/日系动画电影/)
    assert.equal(generated.segments.reduce((total,shot)=>total+shot.duration_seconds,0),30)
    assert.equal(generated.segments.length,3)
    assert.match(generated.segments[0].video_prompt,/画面：悠斗站在站台柱旁[\s\S]*运镜：固定机位[\s\S]*悠斗：雨停了。/)
    assert.match(generated.segments[1].video_prompt,/无对白、无旁白/)
    assert.equal(generated.segments[2].dialogue,'澪、哥哥：等一等。')
    const reviewed=await finish(await api(sequelPath+'/scripts/cast','POST',{adjustment:'保留三位独立角色'}))
    assert.equal(reviewed.status,'DONE',reviewed.error_message)
    const afterReview=await api(sequelPath)
    assert.equal(afterReview.script,generated.script)
    assert.deepEqual(afterReview.segments.map(shot=>shot.id),generated.segments.map(shot=>shot.id))
    assert.equal(afterReview.cast.find(person=>person.extracted_name==='悠斗').character_version_id,characterJob.result_json.character_version_id)
    const scene = await api('/api/story/scene-library','POST',{name:'站台 夜晚'})
    const sceneVersion = scene.versions[0].id
    await api(sequelPath+'/segment-scenes','PUT',{segmentIds:afterReview.segments.map(shot=>shot.id),sceneVersionId:sceneVersion})
    const badBoard = await finish(await api(sequelPath+'/scripts/storyboard','POST',{segmentCount:3,directorStyle:'错误分镜测试'}))
    assert.equal(badBoard.status,'FAILED')
    assert.deepEqual((await api(sequelPath)).segments.map(shot=>shot.id),afterReview.segments.map(shot=>shot.id))
    const newBoard = await finish(await api(sequelPath+'/scripts/storyboard','POST',{segmentCount:3}))
    assert.equal(newBoard.status,'DONE',newBoard.error_message)
    const reextracted = await api(sequelPath)
    assert.equal(reextracted.script,script)
    assert.ok(reextracted.segments.every(shot=>shot.scene_version_id===sceneVersion))
    const shotHistory = await api(sequelPath+'/workbench/history?scope=shots')
    assert.deepEqual(shotHistory.items.at(-1).snapshot.segments.map(shot=>shot.id),afterReview.segments.map(shot=>shot.id))
    const history = await api(sequelPath+'/workbench/history?scope=script')
    const prior = history.items.find(revision=>revision.include_shots && revision.snapshot.script==='悠斗：雨停了。')
    const restored = await api(sequelPath+'/workbench/history/'+prior.id+'/restore','POST')
    assert.equal(restored.script,'悠斗：雨停了。')
    assert.equal(restored.segments[0].id,oldShot.id)
    const newVersion = await api('/api/story/characters/'+characterJob.result_json.character_id+'/versions','POST',{identityPrompt:'悠斗穿深色制服'})
    const libraryJob = await finish(await api('/api/story/character-versions/'+newVersion.id+'/generate','POST',{
      view:'turnaround',projectId:sequel.project.id,
    }))
    assert.equal(libraryJob.status,'DONE',libraryJob.error_message)
    assert.match(calls.at(-1).body.prompt,/三视图/)
    assert.match(calls.at(-1).body.prompt,/赛璐璐上色/)
    const draftJob = await finish(await api(sequelPath+'/workbench/media','POST',{
      operation:'image',targetKind:'character',target:'岬',prompt:'岬，黑色短发',confirm:true,
    }))
    assert.equal(draftJob.status,'DONE',draftJob.error_message)
    assert.match(calls.at(-1).body.prompt,/三视图/)
    const added = await api('/api/story/projects/'+sequel.project.id+'/cast','POST',{
      castName:'岬',description:'黑色短发',faceMediaId:draftJob.result_json.id,
    })
    const stored = (await api(sequelPath)).cast.find(person=>person.id===added.id)
    assert.equal(stored.extracted_name,'岬')
    assert.equal(stored.face_url,draftJob.result_json.url)
    assert.equal(stored.full_body_url,draftJob.result_json.full_body_url)

    const withSecond = await api(sequelPath+'/segments','POST',{})
    await api('/api/story/segments/'+withSecond.segments[1].id,'PATCH',{videoPrompt:'悠斗换上浅色风衣。'})
    const lookReview = await finish(await api(sequelPath+'/scripts/cast','POST',{adjustment:'补风衣造型'}))
    assert.equal(lookReview.status,'DONE',lookReview.error_message)
    assert.equal(lookReview.result_json.pending_look_count,2)
    const beforeLook = await api(sequelPath)
    const lead = beforeLook.cast.find(item=>item.id===cast.id)
    assert.deepEqual(lead.looks.map(item=>item.name),['校服','换装后'])
    assert.deepEqual(beforeLook.segments.map(shot=>shot.characters[0].look_name),['校服','换装后'])
    const createdLook = await finish(await api(sequelPath+'/cast/'+lead.id+'/generate-character','POST',{lookId:lead.looks[1].id}))
    assert.equal(createdLook.status,'DONE',createdLook.error_message)
    assert.equal(calls.at(-1).path,'/images/edits')
    assert.match(calls.at(-1).body.prompt,/悠斗穿浅色风衣/)
    assert.doesNotMatch(calls.at(-1).body.prompt,/悠斗穿黑色校服/)
    assert.deepEqual(Buffer.from(await calls.at(-1).body.image.arrayBuffer()),frontPNG)
    const afterLook = await api(sequelPath)
    assert.equal(afterLook.cast.find(item=>item.id===cast.id).character_version_id,characterJob.result_json.character_version_id)
    assert.equal(afterLook.segments[0].characters[0].face_url,'')
    assert.equal(afterLook.segments[1].characters[0].face_url,createdLook.result_json.face_url)
    assert.ok(afterLook.segments[1].characters[0].full_body_url)

    const referenceAssetId = draftJob.result_json.id
    const targetShot = afterLook.segments[1]
    const shotPath = '/api/story/segments/' + targetShot.id
    const sourcePrompt = '悠斗穿浅色风衣，站在路灯下望向月台。'
    const referenceFrame = await finish(await api(shotPath + '/regenerate', 'POST', {
      referenceAssetId, sourcePrompt, instruction: '保留蓝色夜景光线',
    }))
    assert.equal(referenceFrame.status, 'DONE', referenceFrame.error_message)
    assert.equal(calls.at(-1).path, '/images/edits')
    const lookImage = targetShot.characters[0].full_body_url
    const frontResponseForLook = await fetch(app.origin + lookImage, { headers:{ Cookie: 'framemark_desktop_session=' + app.secret } })
    const sheetResponse = await fetch(app.origin + draftJob.result_json.url, { headers:{ Cookie: 'framemark_desktop_session=' + app.secret } })
    const uploaded = await Promise.all(calls.at(-1).body.images.map(async image => Buffer.from(await image.arrayBuffer())))
    assert.deepEqual(uploaded, [Buffer.from(await frontResponseForLook.arrayBuffer()), Buffer.from(await sheetResponse.arrayBuffer())])
    assert.deepEqual(referenceFrame.payload_json.character_references, [{ character_id:lead.id,
      version_id:createdLook.result_json.character_version_id, url:lookImage }])
    assert.match(calls.at(-1).body.prompt, /第 1 张参考图：悠斗（换装后）/)
    assert.match(calls.at(-1).body.prompt, /出镜人物：悠斗，换装后\r?\n/)
    assert.match(calls.at(-1).body.prompt, /站在路灯下.*日系动画电影.*保留蓝色夜景光线/s)
    const updatedShot = (await api(sequelPath)).segments[1]
    assert.equal(updatedShot.frame_url, referenceFrame.result_json.url)
    assert.equal(updatedShot.video_prompt, targetShot.video_prompt)
    assert.deepEqual(updatedShot.video_settings_json, targetShot.video_settings_json)

    const withoutCast = await finish(await api(shotPath + '/regenerate', 'POST', { sourcePrompt, referenceMode: 'VIDEO' }))
    assert.equal(withoutCast.status, 'DONE', withoutCast.error_message)
    assert.equal(calls.at(-1).path, '/images/generations')
    assert.deepEqual(withoutCast.payload_json.character_references, [])
  } finally {
    await app?.close()
    await new Promise(resolve => provider.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
})
