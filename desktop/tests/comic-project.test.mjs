import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { findComicPanels } from '../src/utils/comicPanels.js'

const require = createRequire(import.meta.url)
const ffmpeg = require('ffmpeg-static')
const run = promisify(execFile)

test('comic panels keep row order and respect the selected reading direction', () => {
  const width = 200, height = 200
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (const y of [6, 106]) {
    for (const x of [6, 106]) {
      for (let row = y; row < y + 88; row += 1) {
        for (let col = x; col < x + 88; col += 1) data[(row * width + col) * 4] = 100
      }
    }
  }
  const positions = panels => panels.map(({ x, y }) => [x, y])
  assert.deepEqual(positions(findComicPanels({ data, width, height })), [[6, 6], [106, 6], [6, 106], [106, 106]])
  assert.deepEqual(positions(findComicPanels({ data, width, height }, true)), [[106, 6], [6, 6], [106, 106], [6, 106]])
})

test('comic import queues one video per panel and automatically merges the episode once', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'framemark-comic-test-'))
  const directory = path.join(workspace, 'workspace')
  const fixture = path.join(workspace, 'fixture.mp4')
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
  const generationInputs = []
  const completions = []
  const h3 = require('../desktop/local-h3.cjs')
  const originalH3 = h3.createLocalH3
  let app, queue = Promise.resolve()
  try {
    await run(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=orange:s=320x180:r=24', '-t', '4', '-c:v', 'libx264', fixture])
    const rendered = await readFile(fixture)
    h3.createLocalH3 = () => ({
      schedule(task) { queue = queue.then(task); return queue },
      async generate(config, input) {
        generationInputs.push(input)
        assert.deepEqual(await input.images[0].read(), image)
        return rendered
      },
      close() {},
    })
    const { startServer } = require('../desktop/server.cjs')
    app = await startServer({ directory, staticDirectory: directory, ffmpeg, onVideoCompleted: result => {
      completions.push({ ...result, video:app.store.get(result.id), currentVideoId:app.store.get(result.segmentId).current_video_id })
    } })
    async function api(url, method = 'GET', data) {
      const headers = { Cookie: 'framemark_desktop_session=' + app.secret }
      if (data && !(data instanceof FormData)) headers['Content-Type'] = 'application/json'
      const response = await fetch(app.origin + url, {
        method, headers, body: data instanceof FormData ? data : JSON.stringify(data),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.detail)
      return result
    }
    async function upload(name) {
      const form = new FormData()
      form.set('file', new Blob([image], { type: 'image/png' }), name)
      return api('/api/story/media/uploads', 'POST', form)
    }
    const [source, first, second] = await Promise.all([upload('第01页.png'), upload('1.png'), upload('2.png')])
    const payload = {
      requestId: randomUUID(), aspectRatio: '9:16',
      pages: [{ name: '第01页.png', assetId: source.id, shotAssetIds: [first.id, second.id] }],
    }
    const endpoint = '/api/story/comic-projects'
    const episode = await api(endpoint, 'POST', payload)
    assert.equal((await api(endpoint, 'POST', payload)).id, episode.id)
    assert.equal(episode.project.entry_mode, 'COMIC')
    assert.deepEqual(episode.project.comic_page_asset_ids, [source.id])
    assert.deepEqual(episode.segments.map(shot => shot.frame_url), [first.url, second.url])
    assert.deepEqual(episode.segments.map(shot => shot.video.status), ['QUEUED', 'QUEUED'])
    await queue
    let finished
    for (let attempt = 0; attempt < 160; attempt += 1) {
      finished = await api('/api/story/episodes/' + episode.id)
      if (['DONE', 'FAILED'].includes(finished.latest_export?.status)) break
      await setTimeout(50)
    }
    assert.equal(generationInputs.length, 2)
    assert.deepEqual(completions.map(result=>result.shotNumber), ['1-1','1-2'])
    assert.ok(completions.every(result=>result.video.status==='SUCCEEDED' && result.video.output_url && result.id===result.currentVideoId))
    assert.equal(finished.latest_export?.status, 'DONE', finished.latest_export?.error_message)
    assert.equal(finished.project.status, 'COMPLETED')
    const output = finished.latest_export.result_json
    assert.deepEqual(output.timeline.map(item => item.segment_id), episode.segments.map(item => item.id))
    const playback = await fetch(app.origin + output.output_url, {
      headers: { Cookie: 'framemark_desktop_session=' + app.secret, Range: 'bytes=0-15' },
    })
    assert.equal(playback.status, 206)
    const movie = Buffer.from(await playback.arrayBuffer())
    assert.equal(movie.subarray(4, 8).toString(), 'ftyp')
  } finally {
    h3.createLocalH3 = originalH3
    await app?.close()
    await rm(workspace, { recursive: true, force: true })
  }
})
