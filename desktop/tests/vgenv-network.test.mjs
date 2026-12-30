import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCloudH3, videoPlan } from '../desktop/cloud-h3.cjs'

const reset = () => new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'ECONNRESET' }) })

test('vgenv V4 quotes and submits the same effective deoil setting', async t => {
  const calls = []
  const cloud = createCloudH3(async (url, options) => {
    const path = new URL(url).pathname
    if (path === '/v4/models') return Response.json({ data: [{ id: 'base', configurations: [
      { tier: 'standard', combat_enhancement: true },
    ] }] })
    calls.push([path, JSON.parse(options.body).deoil])
    return Response.json({ id: 'job_ok' })
  })
  t.after(() => cloud.close())
  const defaults = { prompt: 'A quiet river', resolution: '480p', duration: 5, ratio: '16:9',
    tier: 'standard', images: [], videos: [], audio: [] }
  for (const [settings, enabled] of [
    [{}, true], [{ tier: 'fast', deoil: false }, false], [{ tier: 'quality' }, false],
    [{ combatEnhancement: true }, false], [{ resolution: '2k' }, false],
  ]) {
    const plan = videoPlan('vgenv', { ...defaults, ...settings })
    const body = await cloud.prepare('vgenv', plan, 'key')
    await cloud.quoteVgenv('key', body)
    await cloud.submit('vgenv', 'key', plan, body, 'test')
    assert.deepEqual(calls.splice(0), [['/v4/videos/quote', enabled], ['/v4/videos', enabled]])
  }
})

test('vgenv resumes a lost create response with the same key, body and project', async t => {
  const calls = []
  const jobs = new Map()
  const retries = []
  const body = JSON.stringify({ frame_images: ['first_frame', 'last_frame'].map(frame_type => ({
    type: 'image_url', frame_type, image_url: { url: 'data:image/jpeg;base64,' + 'A'.repeat(2000) },
  })) })
  const cloud = createCloudH3(async (url, options) => {
    if (url.endsWith('/quote')) {
      assert.ok(options.body.length < 1000)
      assert.deepEqual(JSON.parse(options.body).frame_images.map(i => i.frame_type), ['first_frame', 'last_frame'])
      return Response.json({})
    }
    calls.push(options)
    const key = options.headers['Idempotency-Key']
    if (!jobs.has(key)) {
      jobs.set(key, 'job_accepted')
      throw reset()
    }
    return Response.json({ id: jobs.get(key) })
  })
  t.after(() => cloud.close())
  const route = await cloud.quoteVgenv('key', body)
  const task = await cloud.submit('vgenv', 'key', {}, body, 'take-id', { route, onRetry: n => retries.push(n) })
  assert.equal(task, 'job_accepted')
  assert.deepEqual([...jobs.keys()], ['take-id'])
  assert.deepEqual(retries, [1])
  assert.equal(calls.length, 2)
  assert.notEqual(calls[0].dispatcher, calls[1].dispatcher)
  for (const call of calls) {
    assert.equal(call.body, body)
    assert.equal(call.headers.Authorization, 'Bearer key')
  }
})

test('vgenv retries a dropped status check on the same job without displaying a failure', { timeout: 4000 }, async t => {
  const calls = [], states = []
  const cloud = createCloudH3(async (url, options) => {
    calls.push([options.method, new URL(url).pathname])
    if (calls.length === 1) throw reset()
    return Response.json({ status: 'running' })
  })
  t.after(() => cloud.close())
  await cloud.waitForVideo('vgenv', async () => 'key', 'job_test',
    (status, message) => states.push([status, message]), 1, () => !states.length)
  assert.deepEqual(states, [['RUNNING', '']])
  assert.deepEqual(calls, [['GET', '/v4/videos/job_test'], ['GET', '/v4/videos/job_test']])
})

test('an accepted vgenv job downloads its MP4 without forwarding API credentials', async t => {
  const output = 'https://cdn.example/video.mp4'
  const bytes = Buffer.from('000000186674797069736f6d', 'hex')
  const calls = []
  const cloud = createCloudH3(async (url, options) => {
    calls.push({ url, options })
    if (url === output) return new Response(bytes)
    return Response.json({ status: 'succeeded', price: { currency: 'CNY', amount_micros: 320000 }, output: { url: output } })
  })
  t.after(() => cloud.close())
  const result = await cloud.waitForVideo('vgenv', async () => 'key', 'job_done',
    (_, message) => assert.fail(message), 1)
  assert.deepEqual(result.bytes, bytes)
  assert.deepEqual(result.price, { currency: 'CNY', amount_micros: 320000 })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, output)
  assert.ok(calls[1].options.dispatcher)
  assert.equal(calls[1].options.dispatcher, calls[0].options.dispatcher)
  assert.equal(calls[1].options.headers, undefined)
})

test('vgenv account errors do not retry, and shutdown interrupts quote backoff', async t => {
  let calls = 0
  const cloud = createCloudH3(async () => {
    if (++calls === 1) return Response.json({}, { status: 401 })
    throw reset()
  })
  t.after(() => cloud.close())
  await assert.rejects(cloud.quoteVgenv('key', '{}'), /401/)
  const check = cloud.quoteVgenv('key', '{}')
  setImmediate(() => cloud.close())
  await assert.rejects(check, { name: 'AbortError' })
  assert.equal(calls, 2)
})

test('paired frames require a matching live upscale configuration for both images', async t => {
  const config = {
    tier: 'standard', mode: 'fl2va', upscale: '2x', resolutions: ['768p'], aspect_ratios: ['16:9'],
    duration: { min: 2, max: 15 }, inputs: { first_frame: { max: 1 }, last_frame: { max: 1 } },
  }
  const cloud = createCloudH3(async url => {
    assert.equal(new URL(url).pathname, '/v4/models')
    return Response.json({ data: [{ id: 'base', configurations: [
      { ...config, upscale: 'none' },
      { ...config, inputs: { ...config.inputs, last_frame: { max: 0 } } },
      { ...config, tier: 'fast', inputs: { ...config.inputs, audio_guide: { min: 1 } } },
      { ...config, tier: 'quality' },
    ] }] })
  })
  t.after(() => cloud.close())
  const plan = { resolution: '2k', ratio: '16:9', duration: 4 }
  assert.deepEqual(await cloud.framePairTiers('key', plan), ['quality'])
  assert.equal(await cloud.framePairTiers('key', { ...plan, resolution: '768p' }), undefined)
  await assert.rejects(cloud.framePairTiers('key', { ...plan, resolution: '1k' }), /首尾帧/)
})

test('a reset quote retries over IPv4 then Chromium and the create starts on that working route', async t => {
  const dispatchers = []
  const paths = []
  const cloud = createCloudH3(async (url, options) => {
    dispatchers.push(options.dispatcher)
    throw reset()
  }, undefined, async (url, options) => {
    paths.push(new URL(url).pathname)
    assert.equal(options.body, 'same payload')
    assert.equal(options.dispatcher, undefined)
    return Response.json({ id: 'job_recovered' })
  })
  t.after(() => cloud.close())
  const route = await cloud.quoteVgenv('key', 'same payload')
  assert.notEqual(dispatchers[0], dispatchers[1])
  assert.equal(await cloud.submit('vgenv', 'key', {}, 'same payload', 'id', { route }), 'job_recovered')
  assert.deepEqual(paths, ['/v4/videos/quote', '/v4/videos'])
  assert.equal(dispatchers.length, 2)
})

test('unkeyed creates, other providers and explicit rejections are never replayed', async t => {
  let calls = 0
  const cloud = createCloudH3(async (_, options) => {
    calls++
    if (options.headers['Idempotency-Key'] === 'rejected') return Response.json({}, { status: 422 })
    throw reset()
  })
  t.after(() => cloud.close())
  await assert.rejects(cloud.submit('vgenv', 'key', {}, 'body', ''), /提交任务连接中断/)
  await assert.rejects(cloud.submit('compshare', 'key', {}, 'body', 'id'), /提交任务连接中断/)
  await assert.rejects(cloud.submit('vgenv', 'key', {}, 'body', 'rejected'), /422/)
  assert.equal(calls, 3)
})

test('person replacement sends the shot aspect and starts at zero in the locally trimmed window', async t => {
  const window = { start: 4, duration: 5, preserveAudio: true }
  const cloud = createCloudH3(async url => {
    if (url.endsWith('/uploads')) return Response.json({ asset:{ id:'clip' }, upload:{ url:'https://cdn.example/clip' } })
    if (url.endsWith('/complete')) return Response.json({ status:'ready' })
    return new Response()
  }, async (url, kind, limit, label, trim) => {
    assert.equal(trim, kind === 'video' ? window : undefined)
    return { extension:kind === 'video' ? '.mp4' : '.png', bytes:Buffer.from('data') }
  })
  t.after(() => cloud.close())
  const body = JSON.parse(await cloud.prepare('vgenv', {
    creationIntent:'person_replacement', tier:'standard', window, ratio:'16:9', duration:5, resolution:'768p',
    images:['portrait'], videos:['source'], audio:[],
  }, 'key'))
  assert.equal(body.creation_intent, 'person_replacement')
  assert.equal(body.aspect_ratio, '16:9')
  assert.equal(body.motion_start_seconds, 0)
  assert.equal(body.preserve_source_audio, true)
  assert.equal(body.reference_video.asset_id, 'clip')
  assert.equal(body.reference_images.length, 1)
})
