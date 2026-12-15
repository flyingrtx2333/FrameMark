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
