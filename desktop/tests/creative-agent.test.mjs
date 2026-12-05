import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createRequire } from 'node:module'

const { startServer } = createRequire(import.meta.url)('../desktop/server.cjs')

test('creative agent uses the chosen image and current shot, confirms work once, and keeps the conversation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'framemark-agent-'))
  const requests = []
  let interruptNextImage = false
  const exactRequest = '1–3重做，几个人离远点，场景与1-2一致'
  const rangeRequest = '生成镜头 1-3 到 2-1 的分镜图'
  const plans = [
    ['新建一个夜景项目', [{ tool: 'create_project', name: '夜景项目', text: '夜晚的街道' }]],
    ['改成低机位', [{ tool: 'apply_shot_prompt', text: '低机位看向路灯。' }]],
    [exactRequest, [1, 2, 3].map(shot => ({ tool: 'shot_image', shot, text: '重做这三张图。', reference: 'none' }))],
    [rangeRequest, ['1-3', '2-1'].map(shot => ({ tool: 'shot_image', shot, text: '保留夜景。' }))],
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
      const actions = plans.find(([message]) => text.endsWith(message))?.[1]
        || [{ tool: 'shot_image', text: '保留蓝色夜景光线。' }, { tool: 'unknown', text: '无效操作' }]
      const result = { reply: '我准备了这个操作。', actions }
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }))
      return
    }
    const form = await new Response(body, { headers: { 'Content-Type': req.headers['content-type'] } }).formData()
    requests.push({ path: req.url, image: await form.get('image').text(), prompt: form.get('prompt') })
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
    const response = await api(path + '/messages', 'POST', { text: '参考这张图生成分镜图', context, attachmentId: upload.id })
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
    await api(shotPath, 'DELETE')
    const afterDelete = (await api(path)).messages.flatMap(item => item.actions || [])
    const renamed = afterDelete.find(item => item.id === action.id)
    assert.equal(renamed.segmentId, thirdShot.id)
    assert.match(renamed.scope, /镜头 1-2 · 场景参考 1-1/)
    await api('story/segments/'+thirdShot.id, 'DELETE')
    const deleted = (await api(path)).messages.at(-1).actions[0]
    assert.equal(deleted.id, range[0].id)
    assert.equal(deleted.status, 'CANCELLED')
    assert.match(deleted.scope, /已删除/)
  } finally {
    await app.close()
    await new Promise(resolve => provider.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
})
