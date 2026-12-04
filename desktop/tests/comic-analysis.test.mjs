import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'

const require = createRequire(import.meta.url)
const ffmpeg = require('ffmpeg-static')
const run = promisify(execFile)

test('comic preparation resumes after a repair error and delivers dialogue, masked images, and one shared cast', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'framemark-comic-analysis-'))
  const originalH3 = require('../desktop/local-h3.cjs').createLocalH3
  let app, provider, queue = Promise.resolve()
  const inputs = [], requests = { vision: 0, edit: 0 }
  try {
    const picture = join(directory, 'panel.png'), video = join(directory, 'video.mp4'), replacement = join(directory, 'repair.png')
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=160x120',
      '-vf', 'drawbox=x=8:y=70:w=130:h=44:color=blue:t=fill', '-frames:v', '1', '-threads', '1', picture])
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=96x64', '-frames:v', '1', '-threads', '1', replacement])
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=180x320:r=24', '-t', '4', '-c:v', 'libx264', video])
    const source = await readFile(picture), rendered = await readFile(video), repair = await readFile(replacement)
    async function pixels(bytes, format) {
      const file = join(directory, randomUUID() + '.png')
      await writeFile(file, bytes)
      const { stdout } = await run(ffmpeg, ['-v', 'error', '-i', file, '-frames:v', '1', '-threads', '1',
        '-pix_fmt', format, '-f', 'rawvideo', 'pipe:1'], { encoding: 'buffer', maxBuffer: 10 * 1024 * 1024 })
      return stdout
    }
    provider = createServer(async (request, response) => {
      try {
        const chunks = []
        for await (const bytes of request) chunks.push(bytes)
        const body = Buffer.concat(chunks)
        if (request.url === '/v1/chat/completions') {
          requests.vision += 1
          const data = JSON.parse(body)
          assert.equal(data.model, 'comic-vision')
          assert.equal(data.messages[0].content.filter(item => item.type === 'image_url').length, 2)
          const parsed = {
            summary: '女孩在门口认出来客。',
            characters: [{ id: 'C1', name: '豆包', description: '短发红围巾' }],
            panels: [
              { index: 1, scene: '门口', action: '豆包打开门', h3Action: 'A girl opens the door and says <d>[Mandarin] 你来了。</d>', cast: ['C1'],
                dialogue: [{ speaker: 'C1', text: '你来了。' }], bubbles: [[150, 100, 450, 370]],
                references: [{ id: 'C1', face: [180, 600, 470, 775], body: [100, 550, 650, 970] }] },
              { index: 2, scene: '门口', action: '豆包微笑', h3Action: 'The girl smiles.', cast: ['C1'], dialogue: [], bubbles: [], references: [] },
            ],
          }
          response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(parsed) } }] }))
          return
        }
        assert.equal(request.url, '/v1/images/edits')
        requests.edit += 1
        if (requests.edit === 1) { response.writeHead(503).end(); return }
        const form = await new Request('http://localhost/images/edits', {
          method: 'POST', body, headers: { 'Content-Type': request.headers['content-type'] },
        }).formData()
        assert.equal(form.get('model'), 'comic-edit')
        const mask = Buffer.from(await form.get('mask').arrayBuffer())
        const width = mask.readUInt32BE(16)
        const rgba = await pixels(mask, 'rgba')
        assert.equal(rgba[3], 255)
        assert.equal(rgba[(220 * width + 400) * 4 + 3], 0)
        response.end(JSON.stringify({ data: [{ b64_json: repair.toString('base64') }] }))
      } catch (error) {
        response.writeHead(500).end(error.message)
      }
    })
    await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
    require('../desktop/local-h3.cjs').createLocalH3 = () => ({
      schedule(task) { queue = queue.then(task); return queue },
      async generate(_config, input) { inputs.push(input); return rendered },
      close() {},
    })
    app = await require('../desktop/server.cjs').startServer({ directory, staticDirectory: directory, ffmpeg })
    const headers = { Cookie: 'framemark_desktop_session=' + app.secret }
    async function api(url, data, method = data ? 'POST' : 'GET') {
      const response = await fetch(app.origin + url, {
        method, headers: data instanceof FormData ? headers : { ...headers, 'Content-Type': 'application/json' },
        body: data instanceof FormData ? data : JSON.stringify(data),
      })
      const result = await response.json()
      assert.equal(response.status, 200, result.detail)
      return result
    }
    await api('/api/local/settings', { baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
      comicVisionModel: 'comic-vision', comicEditModel: 'comic-edit' }, 'PUT')
    const form = new FormData()
    form.set('file', new Blob([source], { type: 'image/png' }), '第1页.png')
    const media = await api('/api/story/media/uploads', form)
    const episode = await api('/api/story/comic-projects', { enrich: true, requestId: randomUUID(), aspectRatio: '9:16',
      pages: [{ name: '第1页.png', assetId: media.id, shotAssetIds: [media.id, media.id] }] })
    const episodePath = '/api/story/episodes/' + episode.id
    async function waitFor(read, finished) {
      for (let attempt = 0; attempt < 180; attempt += 1) {
        const value = await read()
        if (finished(value)) return value
        await setTimeout(50)
      }
      throw new Error('漫画任务超时')
    }
    const firstJob = episode.jobs.find(job => job.job_type === 'COMIC_ANALYSIS')
    const jobPath = '/api/story/jobs/'
    const finishedJob = job => ['DONE', 'FAILED'].includes(job?.status)
    assert.equal((await waitFor(() => api(jobPath + firstJob.id), finishedJob)).status, 'FAILED')
    assert.equal(inputs.length, 0)
    const retry = await api(episodePath + '/comic-analysis', {})
    const result = await waitFor(() => api(jobPath + retry.id), finishedJob)
    assert.equal(result.status, 'DONE', result.error_message)
    assert.deepEqual(requests, { vision: 1, edit: 2 })
    const completed = await waitFor(() => api(episodePath), value => finishedJob(value.latest_export))
    assert.equal(completed.latest_export.status, 'DONE', completed.latest_export.error_message)
    assert.equal(completed.cast.length, 1)
    assert.ok(completed.cast[0].face_url && completed.cast[0].full_body_url)
    assert.deepEqual(completed.segments[0].character_ids, completed.segments[1].character_ids)
    assert.match(completed.script, /豆包：你来了。/)
    assert.equal(completed.segments[0].comic_original_frame_url, media.url)
    assert.notEqual(completed.segments[0].frame_url, media.url)
    assert.equal(completed.segments[1].frame_url, media.url)
    assert.deepEqual(inputs.map(input => input.images.length), [2, 2])
    const clean = await readFile(join(directory, completed.segments[0].frame_url.slice(1)))
    const repaired = await pixels(clean, 'rgb24'), original = await pixels(source, 'rgb24')
    const sample = (image, x, y) => [...image.subarray((y * 160 + x) * 3, (y * 160 + x) * 3 + 3)]
    assert.deepEqual(sample(repaired, 25, 95), sample(original, 25, 95))
    assert.notDeepEqual(sample(repaired, 40, 25), sample(original, 40, 25))
    assert.ok(completed.latest_export.result_json.subtitle_url)
  } finally {
    require('../desktop/local-h3.cjs').createLocalH3 = originalH3
    await app?.close()
    if (provider) await new Promise(resolve => provider.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
})
