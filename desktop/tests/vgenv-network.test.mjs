import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCloudH3 } from '../desktop/cloud-h3.cjs'

const reset = () => new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'ECONNRESET' }) })

test('vgenv recovers a lost quote without replaying the paid submission', async t => {
  const calls = []
  const cloud = createCloudH3(async (url, options) => {
    calls.push([new URL(url).pathname, options.body, options.headers['Idempotency-Key']])
    if (calls.length === 2) return Response.json({})
    throw reset()
  })
  t.after(() => cloud.close())
  await cloud.quoteVgenv('key', 'body')
  await assert.rejects(cloud.submit('vgenv', 'key', {}, 'body', 'id'), /vgenv 提交任务连接中断/)
  assert.deepEqual(calls, [
    ['/v3/videos/quote', 'body', undefined], ['/v3/videos/quote', 'body', undefined], ['/v3/videos', 'body', 'id'],
  ])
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

test('a reset quote retries over IPv4 then Chromium, never replaying a paid request', async t => {
  const dispatchers = []
  const cloud = createCloudH3(async (url, options) => {
    dispatchers.push(options.dispatcher)
    throw reset()
  }, undefined, async (url, options) => {
    assert.equal(url, 'https://api.vgenv.com/v3/videos/quote')
    assert.equal(options.body, 'same payload')
    assert.equal(options.dispatcher, undefined)
    return Response.json({})
  })
  t.after(() => cloud.close())
  await cloud.quoteVgenv('key', 'same payload')
  assert.notEqual(dispatchers[0], dispatchers[1])
  await assert.rejects(cloud.submit('vgenv', 'key', {}, 'same payload', 'id'), /提交任务连接中断/)
  assert.equal(dispatchers.length, 3)
})
