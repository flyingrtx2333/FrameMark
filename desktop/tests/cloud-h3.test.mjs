import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startServer } from '../desktop/server.cjs'
import { videoPlan } from '../desktop/cloud-h3.cjs'

test('cloud H3 routes frame pairs and references through the supported AutoDL workflows', () => {
  const input = {
    prompt:'Animate the street.', resolution:'480p', duration:5, ratio:'16:9',
    images:[], videos:[], audio:[],
  }
  const workflow = overrides => videoPlan('autodl',{...input,...overrides}).workflow
  assert.equal(workflow({}), 'minimax_h3_lightx2v_no_pic')
  assert.equal(workflow({images:['scene']}), 'minimax_h3_lightx2v_v5')
  assert.equal(workflow({images:['scene'],duration:12}), 'minimax_h3_lightx2v_v5_15s')
  assert.equal(workflow({first:'start',last:'end'}), 'minimax_h3_lightx2v')
  assert.equal(workflow({images:['scene'],audio:['voice']}), 'minimax_h3_image_audio_to_video_v2')
  assert.throws(() => workflow({first:'start'}), /需要两张图片/)
  assert.throws(() => workflow({videos:['motion']}), /不支持参考视频/)
  assert.throws(() => workflow({images:['scene'],audio:['voice'],duration:11}), /最长 10 秒/)
})

test('desktop cloud providers use independent credentials and resume a submitted task without another chargeable request', async () => {
  const directory = await mkdtemp(join(tmpdir(),'framemark-cloud-h3-'))
  const calls = []
  const completions = []
  const mp4 = Buffer.from('0000ftypisom0000')
  let credentials = {}
  let canFinish = false
  const vault = { load:async()=>({...credentials}), save:async keys=>{credentials={...keys}} }
  const textModel = createServer(async (request,response)=>{
    for await (const _ of request) { /* Consume the request before responding. */ }
    response.writeHead(200,{'Content-Type':'application/json'})
    response.end(JSON.stringify({choices:[{message:{content:JSON.stringify({summary:'A neon street at dusk.',
      detailed_description:'The camera moves along the street.',overall_soundscape:'Footsteps.',non_diegetic_music:'N/A'})}}]}))
  })
  await new Promise(resolve=>textModel.listen(0,'127.0.0.1',resolve))
  const fetchCloudVideo = async (address, options = {}) => {
    const url = new URL(address)
    const body = options.body && JSON.parse(options.body)
    calls.push({url,method:options.method,headers:options.headers,body})
    if (url.host === 'results.example') return new Response(mp4)
    if (url.pathname.endsWith('point_usage_summary')) return Response.json({available_points:50})
    if (url.host === 'cp.compshare.cn') {
      if (options.method === 'POST') return Response.json({task_id:'share-123'})
      return Response.json(canFinish ? {
        status:'succeeded', resolution:'480P', duration:5, content:{url:'https://results.example/share.mp4'},
      } : {status:'running'})
    }
    assert.equal(url.host,'autodl.art')
    if (options.method === 'POST') return Response.json({code:'Success',data:{task_id:'auto-123'}})
    return Response.json({code:'Success',data:{status:'completed',results:[
      {type:'video',file_type:'mp4',url:'https://results.example/auto.mp4'},
    ]}})
  }
  const start = () => startServer({directory,staticDirectory:directory,vault,fetchCloudVideo,cloudPollMs:10,
    onVideoCompleted: result => completions.push(result)})
  let app
  async function api(path, method = 'GET', input, expectedStatus = 200) {
    const multipart = input instanceof FormData
    const response = await fetch(app.origin + path,{
      method,headers:{Cookie:'framemark_desktop_session='+app.secret,...(multipart ? {} : {'Content-Type':'application/json'})},
      body:multipart ? input : JSON.stringify(input),
    })
    const result=await response.json()
    assert.equal(response.status,expectedStatus,JSON.stringify(result))
    return result
  }
  async function waitFor(videoId, check) {
    for (let attempt=0;attempt<80;attempt++) {
      const video=await api('/api/story/videos/'+videoId)
      if (check(video)) return video
      assert.notEqual(video.status,'FAILED',video.error_message)
      await delay(10)
    }
    assert.fail('Video did not reach expected state')
  }
  try {
    app=await start()
    await api('/api/local/settings','PUT',{videoBackend:'h3-single',baseUrl:'http://127.0.0.1:'+textModel.address().port+'/v1',textModel:'fixture'})
    await api('/api/local/settings','PUT',{videoBackend:'compshare',compshareApiKey:'sk-ml-test-only',autodlApiKey:'test-autodl-token'})
    const config=await api('/api/local/settings')
    assert.equal(config.hasCompshareApiKey,true)
    assert.equal(config.hasAutodlApiKey,true)
    assert.equal(config.h3LocalBackend,'h3-single')
    assert.doesNotMatch(JSON.stringify(config),/sk-ml-test-only|test-autodl-token/)
    const options=await api('/api/story/video-options')
    assert.equal(options.default_model,'MiniMax-H3')
    assert.deepEqual(options.models.map(model=>model.model_name),['FrameMark-H3-Q3','MiniMax-H3','AutoDL-MiniMax-H3'])
    assert.equal((await api('/api/story/wallet/video-estimate','POST',{modelName:'FrameMark-H3-Q3'})).billing_mode,'LOCAL_H3')
    const form=new FormData()
    form.append('file',new File(['jpeg fixture'],'scene.jpg',{type:'image/jpeg'}))
    const image=await api('/api/story/media/uploads','POST',form)
    const settings={prompt:'Animate the street.',durationSeconds:5,aspectRatio:'16:9',resolution:'480p',confirmCost:true}
    const share=await api('/api/story/quick-videos','POST',{...settings,modelName:'MiniMax-H3',referenceAssetIds:[image.id]})
    await waitFor(share.id, video=>video.provider_task_id==='share-123')
    assert.deepEqual(completions,[])
    const create=calls.find(call=>call.url.host==='cp.compshare.cn' && call.method==='POST')
    assert.equal(create.headers.Authorization,'Bearer sk-ml-test-only')
    assert.equal(create.headers['Idempotency-Key'],share.id)
    assert.equal(create.body.use_context_ir,true)
    assert.match(create.body.content[1].image_url.url,/^data:image\/jpeg;base64,/)
    await api('/api/local/settings','PUT',{videoBackend:'autodl'})
    await app.close()
    app=null
    canFinish=true
    app=await start()
    const completed=await waitFor(share.id, video=>video.status==='SUCCEEDED')
    assert.match(completed.output_url,/^\/media\/.*\.mp4$/)
    assert.deepEqual(completions.map(result=>result.id),[share.id])
    assert.equal(calls.filter(call=>call.url.host==='cp.compshare.cn' && call.method==='POST').length,1)
    const episode=await api('/api/story/projects','POST',{title:'云端分镜'})
    await api('/api/story/episodes/'+episode.id+'/scripts/analyze','POST',{content:'夜晚的街道。'})
    const [shot]=(await api('/api/story/episodes/'+episode.id)).segments
    const auto=await api('/api/story/segments/'+shot.id+'/videos','POST',{...settings,modelName:'AutoDL-MiniMax-H3',customReferenceAssetId:image.id})
    await waitFor(auto.id,video=>video.status==='SUCCEEDED')
    const finished=(await api('/api/story/episodes/'+episode.id)).segments[0]
    assert.equal(finished.video.id,auto.id)
    const autoCreate=calls.find(call=>call.url.host==='autodl.art' && call.method==='POST')
    assert.equal(autoCreate.headers.Authorization,'test-autodl-token')
    assert.match(autoCreate.url.pathname,/\/minimax_h3_lightx2v_v5$/)
    assert.equal(autoCreate.body.resolution,'480p横')
    assert.equal(autoCreate.body.ref_image_0,create.body.content[1].image_url.url)
    assert.doesNotMatch(JSON.stringify(finished.video),/sk-ml-test-only|test-autodl-token|data:image/)

    const shotPath='/api/story/segments/'+shot.id
    const cast=app.store.put('cast',{project_id:shot.project_id,extracted_name:'露露',face_url:image.url},shot.project_id)
    const source='画面：@露露走过街口。'
    await api(shotPath,'PATCH',{videoPrompt:source})
    assert.equal((await api(shotPath+'/characters/'+cast.id,'DELETE')).video_prompt,source)
    const draft={...settings,modelName:'MiniMax-H3',prompt:source,useCharacterReferences:true,customReferenceAssetId:image.id}
    assert.deepEqual((await api(shotPath+'/video-prompt-preview','POST',draft)).references.map(item=>item.role),['reference'])
    const optimized=await api(shotPath+'/video-prompt-optimize','POST',{...draft,persistDraft:true})
    const preview=await api(shotPath+'/video-prompt-preview','POST',draft)
    assert.equal(preview.prompt,optimized.prompt)
    assert.equal(preview.optimized,true)
    assert.equal((await api(shotPath+'/video-prompt-preview','POST',{...draft,modelName:'FrameMark-H3-Q3'})).optimized,false)
    await api(shotPath+'/videos','POST',{...draft,modelName:'FrameMark-H3-Q3',resolution:'1080p'},422)
    await api(shotPath+'/videos','POST',{...draft,prompt:preview.prompt,sourcePrompt:source,referenceSignature:preview.signature,durationSeconds:6},409)
    const fromPreview=await api(shotPath+'/videos','POST',{...draft,prompt:preview.prompt,sourcePrompt:source,referenceSignature:preview.signature})
    await waitFor(fromPreview.id,video=>video.status==='SUCCEEDED')
    assert.deepEqual(completions.map(result=>result.id),[share.id,auto.id,fromPreview.id])
    assert.deepEqual(completions.at(-1),{id:fromPreview.id,projectTitle:'云端分镜',episodeId:episode.id,segmentId:shot.id,shotNumber:'1-1'})
    const submitted=calls.filter(call=>call.url.host==='cp.compshare.cn' && call.method==='POST').at(-1)
    assert.equal(submitted.body.content[0].text,preview.prompt)
    assert.equal(submitted.body.use_context_ir,true)
    assert.equal(submitted.body.content[1].role,'reference_image')
    const linked=await api(shotPath+'/characters','PUT',{projectCharacterId:cast.id})
    assert.equal(linked.characters[0].id,cast.id)
    const withCharacter=await api(shotPath+'/video-prompt-preview','POST',draft)
    assert.deepEqual(withCharacter.references.map(({role,name})=>[role,name]),[['identity','露露']])
    assert.equal(withCharacter.outdated,true)
  } finally {
    await app?.close()
    await new Promise(resolve=>textModel.close(resolve))
    await rm(directory,{force:true,recursive:true})
  }
})
