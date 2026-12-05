import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createRequire } from 'node:module'

const { startServer } = createRequire(import.meta.url)('../desktop/server.cjs')

test('conversation compression keeps history and confirmation cards and supplies a rolling summary to new turns', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'framemark-agent-memory-'))
  const summaries = []
  let failCompact = true
  let turnPrompt
  const provider = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const prompt = JSON.parse(Buffer.concat(chunks)).messages[0].content
    let content
    if (prompt.startsWith('为创作 Agent 压缩')) {
      if (failCompact) {
        failCompact = false
        res.writeHead(503).end()
        return
      }
      summaries.push(JSON.parse(prompt.split('\n').at(-1)))
      content = `续聊摘要第 ${summaries.length} 版：夜街保持同一光线。`
    } else {
      turnPrompt = prompt
      content = JSON.stringify({ reply: '延续之前的夜街设定。', actions: [] })
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const open = () => startServer({ directory, staticDirectory: directory })
  let app = await open()
  async function api(path, method = 'GET', data) {
    const res = await fetch(app.origin + '/api/' + path, {
      method, headers: { Cookie: 'framemark_desktop_session=' + app.secret, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    const result = await res.json()
    if (!res.ok) throw Object.assign(new Error(result.detail), { status: res.status })
    return result
  }
  try {
    await api('local/settings', 'PUT', { baseUrl: 'http://127.0.0.1:' + provider.address().port, textModel: 'text-test' })
    const chat = await api('story/creative-agent', 'POST')
    const path = 'story/creative-agent/' + chat.id
    const action = { id:randomUUID(), tool:'create_project', label:'新建项目', scope:'夜景', name:'夜景', status:'PROPOSED' }
    const messages = Array.from({ length: 36 }, (_, i) => ({
      id:randomUUID(), role:i % 2 ? 'assistant' : 'user', text:`第 ${i + 1} 条原文。`,
    }))
    messages[0].workspace = { project:'雨后街道', episode:'第1集', shot:'1-2' }
    messages[1].actions = [action]
    app.store.put('creative-agent-chat', { ...chat, messages })
    const original = await api(path)
    await assert.rejects(api(path + '/compact', 'POST'), { status: 502 })
    assert.deepEqual(await api(path), original)

    const first = await api(path + '/compact', 'POST')
    assert.deepEqual(first.messages, original.messages)
    assert.equal(first.contextSummary.messageCount, 24)
    assert.equal(first.compactableMessages, 2)
    assert.deepEqual(summaries[0].messages[0].workspace, messages[0].workspace)
    assert.equal(summaries[0].messages[1].actions[0].status, 'PROPOSED')
    assert.equal(summaries[0].messages.at(-1).text, '第 24 条原文。')
    const second = await api(path + '/compact', 'POST')
    assert.deepEqual(second.messages, original.messages)
    assert.equal(second.contextSummary.messageCount, 26)
    assert.equal(second.compactableMessages, 0)
    assert.equal(summaries[1].previousSummary, first.contextSummary.text)
    assert.deepEqual(summaries[1].messages.map(item => item.text), ['第 25 条原文。', '第 26 条原文。'])
    assert.deepEqual(await api(path + '/compact', 'POST'), second)
    assert.equal(summaries.length, 2)

    await app.close()
    app = await open()
    const reopened = await api(path)
    assert.deepEqual(reopened, second)
    const confirmed = await api(path + '/actions/' + action.id, 'POST', { decision:'confirm' })
    assert.equal(confirmed.messages[1].actions[0].status, 'DONE')
    const next = await api(path + '/messages', 'POST', { text:'继续聊刚才的创作要求' })
    assert.ok(turnPrompt.includes(second.contextSummary.text))
    assert.match(turnPrompt, /第 27 条原文.*第 36 条原文/s)
    assert.doesNotMatch(turnPrompt, /第 26 条原文/)
    assert.equal(next.messages.length, 38)
  } finally {
    await app.close()
    await new Promise(resolve => provider.close(resolve))
    await rm(directory, { recursive:true, force:true })
  }
})

test('creative agent uses the chosen image and current shot, confirms work once, and keeps the conversation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'framemark-agent-'))
  const requests = []
  let interruptNextImage = false
  let interruptNextReply = false
  const exactRequest = '1–3重做，几个人离远点，场景与1-2一致'
  const rangeRequest = '生成镜头 1-3 到 2-1 的分镜图'
  const closeupsRequest = '应当都是对两个人各自单独的特写'
  const plans = [
    ['新建一个夜景项目', [{ tool: 'create_project', name: '夜景项目', text: '夜晚的街道' }]],
    ['改成低机位', [{ tool: 'apply_shot_prompt', text: '低机位看向路灯。' }]],
    ['修改提示词并新建夜景项目', [
      { tool: 'apply_shot_prompt', text: '低机位推向街口。' },
      { tool: 'create_project', name: '新夜景项目', text: '雨夜的街口' },
    ]],
    ['用自己的分镜图作为参考', [{ tool: 'apply_shot_prompt', shot:'1-2',
      text: '以刚生成的镜头 1–2 分镜图为关键帧参考：保留夜街站位。' }]],
    [exactRequest, [1, 2, 3].map(shot => ({ tool: 'shot_image', shot, text: '重做这三张图。', reference: 'none' }))],
    [rangeRequest, ['1-3', '2-1'].map(shot => ({ tool: 'shot_image', shot, text: '保留夜景。' }))],
    [closeupsRequest, [['1-2', '清华'], ['1-3', '北大']].map(([shot, name]) => ({ tool: 'image', reference: 'previous',
      characters: [name], text: `重做镜头 ${shot} 的分镜图：保留${name}的独立单人特写，定格在抬手完成的一刻。` }))],
  ]
  const provider = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/chat/completions') {
      const content = JSON.parse(body).messages[0].content
      requests.push({ content })
      const text = Array.isArray(content) ? content[0].text : content
      if (interruptNextReply) {
        interruptNextReply = false
        req.socket.destroy()
        return
      }
      const actions = plans.find(([message]) => text.endsWith(message))?.[1]
        || [{ tool: 'shot_image', text: '保留蓝色夜景光线。' }, { tool: 'unknown', text: '无效操作' }]
      const result = { reply: '我准备了这个操作。', actions }
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }))
      return
    }
    if (req.url === '/images/generations') {
      requests.push({ path: req.url, prompt: JSON.parse(body).prompt })
    } else {
      const form = await new Response(body, { headers: { 'Content-Type': req.headers['content-type'] } }).formData()
      const images = await Promise.all(form.getAll('image[]').map(file => file.text()))
      requests.push({ path: req.url, image: await form.get('image')?.text(), images, prompt: form.get('prompt') })
    }
    if (interruptNextImage) {
      interruptNextImage = false
      req.socket.destroy()
      return
    }
    res.end(JSON.stringify({ data: [{ b64_json: Buffer.from('drawn').toString('base64') }] }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const app = await startServer({ directory, staticDirectory: directory })
  const api = async (path, method = 'GET', body) => {
    const form = body instanceof FormData
    const res = await fetch(app.origin + '/api/' + path, {
      method, headers: { Cookie: 'framemark_desktop_session=' + app.secret, ...(form ? {} : { 'Content-Type': 'application/json' }) },
      body: form ? body : JSON.stringify(body),
    })
    const reply = await res.json()
    assert.ok(res.ok, reply.detail)
    return reply
  }
  try {
    await api('local/settings', 'PUT', { baseUrl: 'http://127.0.0.1:' + provider.address().port, textModel: 'text-test', imageModel: 'image-test' })
    const newChat = await api('story/creative-agent', 'POST')
    const path = 'story/creative-agent/' + newChat.id
    const lastAction = chat => chat.messages.at(-1).actions[0]
    const decide = (action, decision) => api(path + '/actions/' + action.id, 'POST', { decision, retryToken: action.retryToken })
    const create = lastAction(await api(path + '/messages', 'POST', { text: '新建一个夜景项目', context: null }))
    assert.equal(app.store.list('project').length, 0)
    const cancelled = await decide(create, 'cancel')
    assert.equal(lastAction(cancelled).status, 'CANCELLED')
    assert.equal(app.store.list('project').length, 0)

    const episode = await api('story/projects', 'POST', { title: '雨后街道', stylePresetKey: 'anime-cinematic' })
    const episodePath = 'story/episodes/' + episode.id
    const { segments: [shot] } = await api(episodePath + '/segments', 'POST', {})
    const shotPath = 'story/segments/' + shot.id
    await api(shotPath, 'PATCH', { videoPrompt: '原来的镜头。' })
    const form = new FormData()
    form.set('file', new Blob(['reference'], { type: 'image/png' }), 'street.png')
    const upload = await api('story/media/uploads', 'POST', form)
    const context = { episodeId: episode.id, segmentId: shot.id, sourcePrompt: '画面是更新过的街道构图。' }
    const turn = {requestId:randomUUID(),text:'参考这张图生成分镜图',context,attachmentId:upload.id}
    interruptNextReply = true
    await assert.rejects(api(path+'/messages','POST',turn), /AI 接口连接失败/)
    const response = await api(path + '/messages', 'POST', turn)
    const modelCalls = requests.length
    assert.deepEqual(await api(path + '/messages', 'POST', turn), response)
    assert.deepEqual(await api(path + '/messages', 'POST', { ...turn, confirmationMode: 'all' }), response)
    assert.equal(requests.length,modelCalls)
    assert.equal(response.messages.at(-2).id,turn.requestId)
    assert.equal(response.messages.at(-1).actions.length, 1)
    const frame = lastAction(response)
    assert.equal(frame.status, 'PROPOSED')
    assert.equal(app.store.list('job', episode.id).length, 0)
    const content = requests.at(-1).content
    assert.match(content[0].text, /日系动画电影.*更新过的街道构图/s)
    assert.equal(content[1].image_url.url, 'data:image/png;base64,' + Buffer.from('reference').toString('base64'))
    await decide(frame, 'confirm')
    await decide(frame, 'confirm')
    let finished
    for (let index = 0; index < 30; index++) {
      finished = lastAction(await api(path))
      if (finished.status !== 'RUNNING') break
      await wait(15)
    }
    assert.equal(finished.status, 'DONE', finished.error)
    assert.equal(requests.filter(item => item.path === '/images/edits').length, 1)
    assert.equal(requests.at(-1).image, 'reference')
    assert.match(requests.at(-1).prompt, /更新过的街道构图.*保留蓝色夜景光线/s)
    assert.equal((await api(episodePath)).segments[0].frame_url, finished.asset.url)
    const libraryPath = 'story/assets?category=frame'
    const [frameAsset] = (await api(libraryPath)).items
    assert.equal(frameAsset.id, finished.asset.id)
    assert.equal(frameAsset.source, 'generated')
    assert.equal(frameAsset.segment_id, shot.id)
    const { segments: [, otherShot] } = await api(episodePath + '/segments', 'POST', {})
    const otherFrame = episodePath + '/workbench/images/' + otherShot.id
    const chosen = await api(otherFrame, 'POST', { kind: 'frame', mediaId: frameAsset.id, expectedUrl: '' })
    assert.equal(chosen.frame_url, frameAsset.url)
    await api(otherFrame, 'POST', { kind: 'frame', mediaId: null, expectedUrl: frameAsset.url })
    await api(episodePath + '/workbench/images/' + shot.id, 'POST', { kind: 'frame', mediaId: null, expectedUrl: frameAsset.url })
    assert.deepEqual((await api(libraryPath)).items, [frameAsset])

    const edit = lastAction(await api(path + '/messages', 'POST', { text: '改成低机位', context }))
    assert.equal(edit.tool, 'apply_shot_prompt')
    assert.match(requests.at(-1).content, /最近对话.*参考这张图生成分镜图/s)
    await api(shotPath, 'PATCH', { videoPrompt: '我手动更新了镜头。' })
    assert.equal(lastAction(await decide(edit, 'confirm')).status, 'FAILED')
    assert.equal((await api(episodePath)).segments[0].video_prompt, '我手动更新了镜头。')

    const backup = await api('local/backup')
    const savedChat = await api(path)
    const legacyMedia = backup.documents.find(row => row.kind === 'media' && row.body.id === frameAsset.id)
    delete legacyMedia.body.frame_library
    app.store.delete(newChat.id)
    app.store.delete(frameAsset.id)
    await api('local/restore', 'POST', { backup, confirm: true })
    assert.deepEqual((await api(path)).messages, savedChat.messages)
    assert.deepEqual((await api(libraryPath)).items, [frameAsset])

    const { segments: [, , thirdShot] } = await api(episodePath + '/segments', 'POST', {})
    const { segments: [, , , fourthShot] } = await api(episodePath + '/segments', 'POST', {})
    app.store.put('segment', { ...fourthShot, scene_key: 'scene-2', scene_order: 2 }, episode.id)
    await api(otherFrame, 'POST', { kind: 'frame', mediaId: upload.id, expectedUrl: '' })
    const corrected = (await api(path + '/messages', 'POST', { text: exactRequest, context })).messages.at(-1)
    const [action] = corrected.actions
    assert.ok(requests.at(-1).content.includes('本轮唯一目标镜头：1-3。'))
    assert.ok(requests.at(-1).content.includes('本轮场景参考镜头：1-2。'))
    assert.equal(corrected.actions.length, 1)
    assert.equal(action.segmentId, thirdShot.id)
    assert.match(action.scope, /镜头 1-3 · 场景参考 1-2/)
    assert.match(corrected.text, /重做镜头 1-3.*场景参考镜头 1-2/)
    assert.equal(action.text, exactRequest)
    assert.equal(requests.filter(item => item.path === '/images/edits').length, 1)

    const stored = app.store.get(newChat.id)
    const original = stored.messages.at(-1).actions[0]
    stored.messages.at(-1).actions.push({ ...original, id: 'old-wrong-plan', segmentId: shot.id, shotNumber: undefined })
    app.store.put('creative-agent-chat', stored)
    const rejected = await fetch(app.origin + '/api/' + path + '/actions/old-wrong-plan', {
      method: 'POST', headers: { Cookie: 'framemark_desktop_session=' + app.secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'confirm' }),
    })
    assert.equal(rejected.status, 409)

    interruptNextImage = true
    assert.equal(lastAction(await decide(action, 'confirm')).status, 'RUNNING')
    for (let index = 0; index < 30; index++) {
      finished = lastAction(await api(path))
      if (finished.status !== 'RUNNING') break
      await wait(15)
    }
    assert.equal(finished.status, 'FAILED')
    assert.match(finished.error, /AI 接口连接失败.*(UND_ERR_SOCKET|ECONNRESET)/)
    assert.ok(finished.retryToken)
    const failedAttempt = finished
    await Promise.all([decide(failedAttempt, 'retry'), decide(failedAttempt, 'retry')])
    for (let index = 0; index < 30; index++) {
      finished = lastAction(await api(path))
      if (finished.status !== 'RUNNING') break
      await wait(15)
    }
    assert.equal(finished.status, 'DONE', finished.error)
    assert.equal(finished.id, action.id)
    assert.equal(finished.error, null)
    assert.equal(finished.retryToken, undefined)
    await decide(failedAttempt, 'retry')
    const attempts = app.store.list('job', episode.id).filter(item => item.payload_json?.segment_id === thirdShot.id)
    assert.deepEqual(attempts.map(item => item.status), ['FAILED', 'DONE'])
    assert.ok(attempts.every(item => item.payload_json.reference_asset_id === upload.id))
    assert.equal(requests.filter(item => item.path === '/images/edits').length, 3)
    const imageRequest = requests.at(-1)
    assert.equal(imageRequest.path, '/images/edits')
    assert.equal(imageRequest.image, 'reference')
    assert.match(imageRequest.prompt, /附图用于延续环境、建筑布局和光线.*几个人离远点/s)
    const range = (await api(path + '/messages', 'POST', { text: rangeRequest, context })).messages.at(-1).actions
    assert.deepEqual(range.map(item => item.segmentId), [thirdShot.id, fourthShot.id])
    for (const name of ['清华', '北大']) {
      const portrait = new FormData()
      portrait.set('file', new Blob([name], { type: 'image/png' }), 'portrait.png')
      const media = await api('story/media/uploads', 'POST', portrait)
      await api(`story/projects/${episode.project.id}/cast`, 'POST', { castName:name, faceMediaId:media.id })
    }
    for (const item of [otherShot, thirdShot]) {
      const updated = await api('story/segments/' + item.id, 'PATCH', { videoPrompt: '清华和北大站在街心。' })
      assert.equal(updated.characters.length, 2)
    }
    const closeups = (await api(path + '/messages', 'POST', { text: closeupsRequest, context })).messages.at(-1).actions
    assert.deepEqual(closeups.map(item => [item.tool, item.segmentId]), [['shot_image', otherShot.id], ['shot_image', thirdShot.id]])
    assert.match(requests.at(-1).content, /"name":"清华","hasReference":true/)
    assert.match(requests.at(-1).content, /省略这些固定特征的重复描写。写清站位、视线、表情、动作和本镜用到的道具。保留剧情或用户明确要求的换装、状态变化及必须入画的字样或细节/)
    const callsBeforeCloseups = requests.length
    for (const closeup of closeups) {
      await decide(closeup, 'confirm')
      let result
      for (let index = 0; index < 30; index++) {
        result = (await api(path)).messages.at(-1).actions.find(item => item.id === closeup.id)
        if (result.status !== 'RUNNING') break
        await wait(15)
      }
      assert.equal(result.status, 'DONE', result.error)
      assert.equal((await api(episodePath)).segments.find(item => item.id === closeup.segmentId).frame_url, result.asset.url)
    }
    const [freshFrame, ownFrameEdit] = requests.slice(callsBeforeCloseups)
    assert.equal(freshFrame.path, '/images/edits')
    assert.equal(freshFrame.image, '清华')
    assert.equal(ownFrameEdit.path, '/images/edits')
    assert.deepEqual(ownFrameEdit.images, ['北大', 'drawn'])
    assert.match(freshFrame.prompt, /本帧出镜的项目角色：清华。/)
    assert.match(freshFrame.prompt, /单一构图铺满画面.*定格在抬手完成的一刻.*去掉分格、动作连环示意/s)
    assert.doesNotMatch(freshFrame.prompt, /重做镜头 1-2 的分镜图/)

    const withFrame = lastAction(await api(path + '/messages', 'POST', { text:'用自己的分镜图作为参考', context }))
    assert.equal(withFrame.text, '@分镜图：保留夜街站位。')
    assert.equal(lastAction(await decide(withFrame, 'confirm')).status, 'DONE')
    const linkedShot = (await api(episodePath)).segments.find(item => item.id === otherShot.id)
    assert.equal(linkedShot.video_prompt, withFrame.text)
    assert.equal(linkedShot.video_settings_json.use_current_frame, true)

    await api(shotPath, 'DELETE')
    const afterDelete = (await api(path)).messages.flatMap(item => item.actions || [])
    const renamed = afterDelete.find(item => item.id === action.id)
    assert.equal(renamed.segmentId, thirdShot.id)
    assert.match(renamed.scope, /镜头 1-2 · 场景参考 1-1/)
    await api('story/segments/'+thirdShot.id, 'DELETE')
    const deleted = (await api(path)).messages.flatMap(item => item.actions || []).find(item => item.id === range[0].id)
    assert.equal(deleted.status, 'CANCELLED')
    assert.match(deleted.scope, /已删除/)

    const autoTurn = {
      requestId: randomUUID(), text: '修改提示词并新建夜景项目', confirmationMode: 'all',
      context: { episodeId: episode.id, segmentId: otherShot.id },
    }
    const autoResponse = await api(path + '/messages', 'POST', autoTurn)
    assert.deepEqual(autoResponse.messages.at(-1).actions.map(item => item.status), ['DONE', 'DONE'])
    assert.equal(autoResponse.messages.flatMap(message => message.actions || []).find(item => item.id === range[1].id).status, 'PROPOSED')
    assert.equal(app.store.get(otherShot.id).video_prompt, '低机位推向街口。')
    assert.match(requests.at(-1).content, /本轮已选择全部确认/)
    const callsBeforeReplay = requests.length
    const projectsBeforeReplay = app.store.list('project').length
    assert.deepEqual(await api(path + '/messages', 'POST', autoTurn), autoResponse)
    assert.equal(requests.length, callsBeforeReplay)
    assert.equal(app.store.list('project').length, projectsBeforeReplay)
  } finally {
    await app.close()
    await new Promise(resolve => provider.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
})

test('inserting shots through the agent preserves the existing shots and their linked assets', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'framemark-agent-insert-'))
  const provider = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const prompt = JSON.parse(Buffer.concat(chunks)).messages[0].content
    const action = prompt.endsWith('加两个分镜')
      ? {tool:'insert_shots',afterShot:'1-2',shots:[
        {text:'画面：眼镜框掠过金光。\n机位：面部特写。',duration:3},
        {text:'画面：眉眼被蓝光照亮。\n机位：反打特写。',duration:3},
      ]}
      : {tool:'storyboard',text:'整集重新生成'}
    const content = JSON.stringify({reply:'请确认分镜操作。',actions:[action]})
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content}}]}))
  })
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve))
  const app = await startServer({directory,staticDirectory:directory})
  async function api(path,method='GET',body) {
    const response = await fetch(app.origin+'/api/'+path,{
      method,headers:{Cookie:'framemark_desktop_session='+app.secret,'Content-Type':'application/json'},body:JSON.stringify(body),
    })
    const result=await response.json()
    assert.equal(response.status,200,result.detail)
    return result
  }
  try {
    await api('local/settings','PUT',{baseUrl:'http://127.0.0.1:'+provider.address().port,textModel:'test'})
    const episode=await api('story/projects','POST',{title:'插入分镜'})
    const path='story/episodes/'+episode.id
    await api(path+'/segments','POST',{})
    await api(path+'/segments','POST',{})
    const {segments:[first,anchor,last]}=await api(path+'/segments','POST',{})
    await api('story/segments/'+anchor.id,'PATCH',{videoPrompt:'这条已生成，原样保留。',frameUrl:'/media/original.png'})
    const video=app.store.put('video',{segment_id:anchor.id,status:'SUCCEEDED',output_url:'/media/original.mp4'},anchor.id)
    app.domain.saveSegment(anchor.id,{currentVideoId:video.id})
    await api('story/segments/'+last.id,'PATCH',{videoPrompt:'下一镜的修改。',videoSettingsJson:{use_current_frame:true}})
    const rawBefore=[first.id,anchor.id,last.id].map(id=>app.store.get(id))
    const context={episodeId:episode.id,segmentId:first.id}
    const chat=await api('story/creative-agent','POST')
    const chatPath='story/creative-agent/'+chat.id
    const badResponse=await api(chatPath+'/messages','POST',{text:'加两个新的分镜',context})
    assert.deepEqual(badResponse.messages.at(-1).actions,[])
    const response=await api(chatPath+'/messages','POST',{text:'加两个分镜',context})
    const [action]=response.messages.at(-1).actions
    assert.equal(action.tool,'insert_shots')
    assert.match(action.scope,/镜头 1-2 后/)
    assert.equal((await api(path)).segments.length,3)
    const confirm=()=>api(chatPath+'/actions/'+action.id,'POST',{decision:'confirm'})
    const result=await confirm()
    await confirm()
    const shots=(await api(path)).segments
    assert.equal(shots.length,5)
    assert.equal(result.messages.at(-1).actions[0].segmentId,shots[2].id)
    assert.deepEqual([shots[0].id,shots[1].id,shots[4].id],[first.id,anchor.id,last.id])
    assert.deepEqual(shots.map(shot=>shot.segment_index),[1,2,3,4,5])
    assert.deepEqual(app.store.get(first.id),rawBefore[0])
    assert.deepEqual(app.store.get(anchor.id),rawBefore[1])
    assert.deepEqual(shots[1].video,video)
    const shifted=app.store.get(last.id)
    assert.deepEqual({...shifted,segment_index:3,updated_at:rawBefore[2].updated_at},rawBefore[2])
    const revisions=app.store.list('revision',episode.id)
    assert.deepEqual(revisions[0].snapshot.segments.map(shot=>shot.id),[first.id,anchor.id,last.id])
    const stale=(await api(chatPath+'/messages','POST',{text:'加两个分镜',context})).messages.at(-1).actions[0]
    await api('story/segments/'+anchor.id,'PATCH',{videoPrompt:'另一处人工修改。'})
    const staleResult=await api(chatPath+'/actions/'+stale.id,'POST',{decision:'confirm'})
    assert.equal(staleResult.messages.at(-1).actions[0].status,'FAILED')
    assert.equal((await api(path)).segments.length,5)
  } finally {
    await app.close()
    await new Promise(resolve=>provider.close(resolve))
    await rm(directory,{recursive:true,force:true})
  }
})
