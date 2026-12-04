import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
const require=createRequire(import.meta.url),{aiClient,endpoint}=require('../desktop/ai.cjs')
const {startServer}=require('../desktop/server.cjs')

test('provider contracts send configured models, protect errors and encode local image references',async()=>{
  const original=globalThis.fetch,requests=[],saved=[],providerTasks=[]
  globalThis.fetch=async(url,options={})=>{
    requests.push({url,headers:options.headers,body:options.body instanceof FormData?options.body:options.body&&JSON.parse(options.body)})
    const result=url.endsWith('/chat/completions')?{choices:[{message:{content:'真实接口响应'}}]}:/\/images\/(generations|edits)$/.test(url)?{data:[{b64_json:Buffer.from('image-fixture').toString('base64')}]}:url.endsWith('/contents/generations/tasks')?{id:'provider-task-123'}:url.endsWith('/provider-task-123')?{status:'succeeded',content:{video_url:'https://media.example/video.mp4'}}:null
    return result?new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}}):new Response('video-fixture',{headers:{'Content-Type':'video/mp4'}})
  }
  const client=aiClient(()=>({baseUrl:'https://ai.example/v1',textModel:'configured-text',imageModel:'configured-image',videoBaseUrl:'https://video.example/v3',videoModel:'configured-video'}),async()=>({apiKey:'test-only-text-key',videoApiKey:'test-only-video-key'}),async(bytes,extension,type)=>{saved.push({bytes,extension,type});return {url:'/media/test'+extension}},async()=> 'data:image/png;base64,aW1hZ2U=')
  try{
    assert.equal(await client.text('剧本要求'),'真实接口响应')
    assert.equal(requests[0].body.model,'configured-text');assert.equal(requests[0].headers.Authorization,'Bearer test-only-text-key')
    await client.image('角色图');assert.equal(saved[0].bytes.toString(),'image-fixture')
    await client.image('角色三视图',{size:'1536x1024',reference:{bytes:Buffer.from('reference'),mimeType:'image/png',filename:'character.png'}})
    const edit=requests.at(-1)
    assert.match(edit.url,/\/images\/edits$/)
    assert.equal(edit.body.get('size'),'1536x1024')
    assert.equal(await edit.body.get('image').text(),'reference')
    const result=await client.video('视频要求',{durationSeconds:7,referenceImageUrls:[{url:'/media/local.png',role:'reference_image'}]},id=>providerTasks.push(id))
    const video=requests.find(item=>item.body?.model==='configured-video')
    assert.equal(video.body.duration,7);assert.equal(video.body.content[1].image_url.url,'data:image/png;base64,aW1hZ2U=');assert.equal(video.body.content[1].role,'reference_image')
    assert.deepEqual(providerTasks,['provider-task-123']);assert.equal(result.provider_task_id,'provider-task-123');assert.equal(saved.at(-1).extension,'.mp4')
    globalThis.fetch=async()=>new Response('sensitive-provider-response',{status:401})
    await assert.rejects(()=>client.text('要求'),error=>error.message.includes('401')&&!error.message.includes('sensitive-provider-response'))
    for(const base of ['http://remote.example','https://user:key@ai.example','https://ai.example?key=secret'])assert.throws(()=>endpoint(base,''))
    assert.equal(endpoint('http://127.0.0.1:1234/v1','/chat/completions'),'http://127.0.0.1:1234/v1/chat/completions')
  }finally{globalThis.fetch=original}
})

test('model discovery and text tests use draft settings without moving a saved key to a different provider', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'framemark-ai-settings-'))
  const requests = []
  function provider() {
    const server = createServer(async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null
      requests.push({ path:req.url, key:req.headers.authorization, model:body?.model })
      const payload = req.url.endsWith('/models')
        ? { data:[{id:'text-model'},{id:'image-model'},{id:'text-model'}] }
        : { choices:[{message:{content:'OK'}}] }
      res.setHeader('Content-Type','application/json')
      res.end(JSON.stringify(payload))
    })
    return new Promise(resolve => server.listen(0,'127.0.0.1',() => resolve(server)))
  }
  const [savedProvider, draftProvider] = await Promise.all([provider(),provider()])
  const url = server => `http://127.0.0.1:${server.address().port}/v1`
  const app = await startServer({ directory,staticDirectory:directory })
  const api = async (route, method, payload) => {
    const response = await fetch(app.origin+'/api/local/'+route, {
      method, headers:{ Cookie:'framemark_desktop_session='+app.secret,'Content-Type':'application/json' },
      body:payload && JSON.stringify(payload),
    })
    const result = await response.json()
    assert.ok(response.ok, result.detail)
    return result
  }
  try {
    const baseUrl = url(draftProvider)
    await api('settings','PUT',{baseUrl:url(savedProvider),textModel:'saved-model',apiKey:'saved-key'})
    const publicSettings = await api('settings','GET')
    assert.equal(publicSettings.hasApiKey,true)
    assert.equal(publicSettings.apiKey,undefined)
    assert.deepEqual(await api('settings/key','POST',{kind:'text'}),{key:'saved-key'})
    const unauthenticated = await fetch(app.origin+'/api/local/settings/key',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'text'}),
    })
    assert.equal(unauthenticated.status,401)
    assert.deepEqual(await api('models','POST',{baseUrl}),{models:['image-model','text-model']})
    assert.deepEqual(requests.at(-1),{path:'/v1/models',key:undefined,model:undefined})
    await api('test','POST',{baseUrl,textModel:'draft-model',apiKey:'draft-key'})
    assert.deepEqual(requests.at(-1),{path:'/v1/chat/completions',key:'Bearer draft-key',model:'draft-model'})
    await api('test','POST',{})
    assert.deepEqual(requests.at(-1),{path:'/v1/chat/completions',key:'Bearer saved-key',model:'saved-model'})
    await api('settings','PUT',{baseUrl,textModel:'draft-model'})
    assert.equal((await api('settings','GET')).hasApiKey,false)
  } finally {
    await app.close()
    savedProvider.close()
    draftProvider.close()
    await rm(directory,{recursive:true,force:true})
  }
})
