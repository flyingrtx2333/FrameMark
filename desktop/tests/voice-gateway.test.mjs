import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import remote from '../desktop/voice/remote.cjs'
import {waveHeader} from '../desktop/voice/render.cjs'
import {startServer} from '../desktop/server.cjs'

const endpoint = 'https://api.flyingrtx.com/v1/audio/'
const key = 'frame-fixture-secret'
const vault = {load:async()=>({voiceApiKey:key})}
const input = {texts:['你好'],style:'soft',direction:'轻声',speed:1.1,seeds:[null]}
const signal = new AbortController().signal
function fixture() {
  const count = 24000
  const header = waveHeader(count*2)
  header.writeUInt32LE(96000,28)
  header.writeUInt16LE(2,32)
  header.writeUInt16LE(16,34)
  const pcm = Buffer.alloc(count*2)
  pcm.writeInt16LE(-14300,2000)
  pcm.writeInt16LE(13000,pcm.length-4000)
  return Buffer.concat([header,pcm])
}
const response = (wav=fixture())=>new Response(wav,{headers:{'content-type':'audio/wav'}})
const run = remote.withVault(vault,(batch,receive,abort=signal)=>remote.run({},batch,abort,()=>{},receive))

test('Private speech uses the pinned endpoint, PCM16 reference and an allowlisted adapter payload',async t=>{
  const calls = []
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    calls.push({url,options})
    return response()
  })
  const source = Buffer.alloc(72000)
  source.writeInt16LE(-17000,1)
  const reference = Buffer.concat([waveHeader(source.length),source]).toString('base64')
  const adapter = {id:'xy44',label:'private',digest:'a'.repeat(64)}
  const received = []
  await run({...input,reference,adapter,texts:['你好','晚安'],seeds:[null,751]},(i,pcm)=>received.push({i,pcm}))
  assert.deepEqual(received.map(item=>item.i),[0,1])
  assert.equal(received[0].pcm.length,72000)
  assert.equal(received[0].pcm.readIntLE(3000,3),-14300*256)
  assert.equal(calls.length,2)
  const {url,options} = calls[0]
  assert.equal(url,endpoint+'speech')
  assert.equal(options.headers.Authorization,'Bearer '+key)
  assert.equal(options.redirect,'error')
  const body = JSON.parse(options.body)
  assert.equal(body.seed,73)
  assert.equal(JSON.parse(calls[1].options.body).seed,751)
  assert.equal(body.instructions,input.direction)
  assert.equal(body.speed,input.speed)
  assert.equal(body.voice,'xiaoyan')
  assert.equal(body.studio.profile,'soft')
  assert.deepEqual(body.studio.adapter,{id:'xy44',digest:adapter.digest})
  assert.equal(Buffer.from(body.studio.reference_pcm16,'base64').readInt16LE(),-17000)
  assert.ok(!options.body.includes(key))
})

test('A refused, corrupt or aborted segment is never saved, replayed or sent to SSH',async t=>{
  let calls=0
  t.mock.method(globalThis,'fetch',async ()=>{
    calls++
    if (calls===1) return new Response('private upstream content',{status:403})
    if (calls===2) return response(fixture().subarray(0,500))
    return response(Buffer.concat([fixture().subarray(0,44),Buffer.alloc(48000)]))
  })
  const receive=()=>assert.fail('unexpected audio')
  await assert.rejects(run(input,receive),e=>e.status===403 && !e.message.includes('private'))
  await assert.rejects(run(input,receive),/不完整/)
  await assert.rejects(run(input,receive),/静音/)
  await assert.rejects(run(input,receive,AbortSignal.abort()),{name:'AbortError'})
  await assert.rejects(run({...input,adapter:{id:'missing'}},receive),/版本不可用/)
  assert.equal(calls,3)
})

test('Desktop settings protect the speech key and the local API cannot unload the shared model', async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'fm-gateway-'))
  const server=await startServer({directory:dir,staticDirectory:dir})
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true})})
  const local=globalThis.fetch
  const requests=[]
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    requests.push([url,options.headers.Authorization,options.body])
    if (url===endpoint+'voices') return Response.json({status:'ready',sample_rate:48000,data:[{id:'xiaoyan'}],studio:true})
    return response()
  })
  const request=(route,method='GET',data)=>local(server.origin+'/api/'+route,
    {method,headers:{'content-type':'application/json'},body:JSON.stringify(data)})
  const save=await request('local/settings','PUT',{voiceApiKey:key})
  assert.equal(save.status,200)
  assert.equal((await save.json()).hasVoiceApiKey,true)
  assert.ok(!(await (await request('local/settings')).text()).includes(key))
  assert.ok(!JSON.stringify(server.store.list('settings')).includes(key))
  assert.equal((await request('local/settings/key','POST',{kind:'voice'})).status,422)
  assert.equal((await request('story/voice/model','POST',{action:'unload'})).status,405)
  assert.equal((await request('story/voice/model')).status,200)
  for (const item of [{builtin:true},{description:'明朗清晰'}]) {
    assert.equal((await request('story/voice/speakers/sample','POST',item)).status,200)
  }
  assert.equal(requests.length,3)
  assert.ok(requests.every(([,auth])=>auth==='Bearer '+key))
  assert.deepEqual(requests.slice(1).map(([, ,raw])=>JSON.parse(raw).studio.profile),['calm','design'])
})
