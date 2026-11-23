import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createRequire } from 'node:module'

const { startServer } = createRequire(import.meta.url)('../desktop/server.cjs')

test('saved production rules reach the matching storyboard and video requests', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'framemark-rules-'))
  const calls = []
  const provider = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    calls.push({ path: req.url, body: JSON.parse(Buffer.concat(chunks)) })
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/chat/completions') {
      res.end(JSON.stringify({ choices: [{ message: { content: '整理好的分镜' } }] }))
    } else if (req.url === '/images/generations') {
      res.end(JSON.stringify({ data: [{ b64_json: 'eA==' }] }))
    } else {
      res.writeHead(400).end('{}')
    }
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  const baseUrl = 'http://127.0.0.1:' + provider.address().port
  let app
  const open = () => startServer({ directory, staticDirectory: directory })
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
  } finally {
    await app?.close()
    await new Promise(resolve => provider.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
})
