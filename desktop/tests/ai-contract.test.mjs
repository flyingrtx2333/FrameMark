import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url),{aiClient,endpoint}=require('../desktop/ai.cjs')

test('provider contracts send configured models, protect errors and encode local image references',async()=>{
  const original=globalThis.fetch,requests=[],saved=[],providerTasks=[]
  globalThis.fetch=async(url,options={})=>{
    requests.push({url,headers:options.headers,body:options.body&&JSON.parse(options.body)})
    const result=url.endsWith('/chat/completions')?{choices:[{message:{content:'真实接口响应'}}]}:url.endsWith('/images/generations')?{data:[{b64_json:Buffer.from('image-fixture').toString('base64')}]}:url.endsWith('/contents/generations/tasks')?{id:'provider-task-123'}:url.endsWith('/provider-task-123')?{status:'succeeded',content:{video_url:'https://media.example/video.mp4'}}:null
    return result?new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}}):new Response('video-fixture',{headers:{'Content-Type':'video/mp4'}})
  }
  const client=aiClient(()=>({baseUrl:'https://ai.example/v1',textModel:'configured-text',imageModel:'configured-image',videoBaseUrl:'https://video.example/v3',videoModel:'configured-video'}),async()=>({apiKey:'test-only-text-key',videoApiKey:'test-only-video-key'}),async(bytes,extension,type)=>{saved.push({bytes,extension,type});return {url:'/media/test'+extension}},async()=> 'data:image/png;base64,aW1hZ2U=')
  try{
    assert.equal(await client.text('剧本要求'),'真实接口响应')
    assert.equal(requests[0].body.model,'configured-text');assert.equal(requests[0].headers.Authorization,'Bearer test-only-text-key')
    await client.image('角色图');assert.equal(saved[0].bytes.toString(),'image-fixture')
    const result=await client.video('视频要求',{durationSeconds:7,referenceImageUrls:[{url:'/media/local.png',role:'reference_image'}]},id=>providerTasks.push(id))
    const video=requests.find(item=>item.body?.model==='configured-video')
    assert.equal(video.body.duration,7);assert.equal(video.body.content[1].image_url.url,'data:image/png;base64,aW1hZ2U=');assert.equal(video.body.content[1].role,'reference_image')
    assert.deepEqual(providerTasks,['provider-task-123']);assert.equal(result.provider_task_id,'provider-task-123');assert.equal(saved[1].extension,'.mp4')
    globalThis.fetch=async()=>new Response('sensitive-provider-response',{status:401})
    await assert.rejects(()=>client.text('要求'),error=>error.message.includes('401')&&!error.message.includes('sensitive-provider-response'))
    for(const base of ['http://remote.example','https://user:key@ai.example','https://ai.example?key=secret'])assert.throws(()=>endpoint(base,''))
    assert.equal(endpoint('http://127.0.0.1:1234/v1','/chat/completions'),'http://127.0.0.1:1234/v1/chat/completions')
  }finally{globalThis.fetch=original}
})
