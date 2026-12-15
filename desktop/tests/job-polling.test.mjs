import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createJobPoller, requireCompleted } from '../src/api/jobPolling.js'

test('one job read serves two observers, a late reply cannot update the previous episode', async () => {
  const request = Promise.withResolvers()
  const started = Promise.withResolvers()
  let reads = 0, current = true
  const {waitForJob} = createJobPoller(() => {
    reads++
    started.resolve()
    return request.promise
  })
  const running = {id:'a', status:'RUNNING'}
  const seen = []
  const first = waitForJob(running, {interval:0, active:()=>current, onUpdate:job=>seen.push(job.status)})
  const other = waitForJob(running, {interval:0})
  await started.promise
  await new Promise(resolve => setTimeout(resolve, 5))
  current = false
  request.resolve({...running, status:'DONE', result_json:{id:42}})
  assert.equal(await first, null)
  assert.deepEqual(seen,['RUNNING'])
  assert.equal((await other).result_json.id,42)
  assert.equal(reads,1)
})

test('aborting a timer leaves the task intact and cancellation is never reported as success', async () => {
  const controller = new AbortController()
  const {waitForJob} = createJobPoller(() => assert.fail('unexpected request'))
  const job = {id:'a', status:'RUNNING'}
  const waiting = waitForJob(job, {signal:controller.signal})
  controller.abort()
  assert.equal(await waiting, null)
  assert.equal(job.status,'RUNNING')
  assert.throws(() => requireCompleted({status:'CANCELLED'}), /取消/)
})
