import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCloudH3 } from '../desktop/cloud-h3.cjs'

const reset = () => new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'ECONNRESET' }) })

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
  assert.deepEqual(calls, [['GET', '/v3/videos/job_test'], ['GET', '/v3/videos/job_test']])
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
    assert.equal(new URL(url).pathname, '/v3/models')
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
  assert.deepEqual(paths, ['/v3/videos/quote', '/v3/videos'])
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
