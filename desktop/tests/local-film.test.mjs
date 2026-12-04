import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url),ffmpeg=require('ffmpeg-static'),execute=promisify(execFile),{startServer}=require('../desktop/server.cjs')
const {comicH3Prompt}=require('../desktop/h3-prompt.cjs')
test('imported local video exports to an actual playable MP4 with audio',async()=>{
  const directory=await fs.mkdtemp(path.join(tmpdir(),'story-film-test-')),file=path.join(directory,'fixture.mp4')
  await execute(ffmpeg,['-y','-f','lavfi','-i','color=c=orange:s=320x180:r=30','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',file])
  const app=await startServer({directory,staticDirectory:directory,ffmpeg})
  const api=async(url,method='GET',data)=>{const response=await fetch(app.origin+url,{method,headers:{Cookie:'framemark_desktop_session='+app.secret,...(data instanceof FormData?{}:{'Content-Type':'application/json'})},body:data instanceof FormData?data:data?JSON.stringify(data):undefined});const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return result}
  try{
    const episode=await api('/api/story/projects','POST',{title:'本机视频导出'})
    await api('/api/story/episodes/'+episode.id+'/scripts/analyze','POST',{content:'场次1：庭院\n甲：出发。'})
    const parsed=await api('/api/story/episodes/'+episode.id)
    const projectPath='/api/story/projects/'+episode.project.id
    const shotPath='/api/story/segments/'+parsed.segments[0].id
    await api(shotPath,'PATCH',{frameUrl:'/storyboard.png'})
    assert.equal((await api(projectPath)).auto_cover.frame_url,'/storyboard.png')
    const form=new FormData();form.set('file',new Blob([await fs.readFile(file)],{type:'video/mp4'}),'fixture.mp4')
    const media=await api('/api/story/media/uploads','POST',form)
    const imported=await api(shotPath+'/external-videos','PUT',{outputUrl:media.url,durationSeconds:1})
    assert.equal((await api(projectPath)).auto_cover.video.id,imported.id)
    const thumbnail=await fetch(app.origin+'/api/story/videos/'+imported.id+'/thumbnail',{
      headers:{Cookie:'framemark_desktop_session='+app.secret},
    })
    assert.equal(thumbnail.headers.get('content-type'),'image/jpeg')
    assert.equal(Buffer.from(await thumbnail.arrayBuffer()).subarray(0,2).toString('hex'),'ffd8')
    const next=await api(shotPath+'/external-videos','PUT',{outputUrl:media.url,durationSeconds:1})
    assert.equal((await api('/api/story/projects'))[0].auto_cover.video.id,next.id)
    const selected=await api(shotPath+'/videos/'+imported.id+'/current','PUT')
    assert.equal(selected.id,imported.id)
    assert.equal(selected.output_url,media.url)
    assert.equal((await api(projectPath)).auto_cover.video.id,imported.id)
    await api(projectPath,'PATCH',{coverUrl:'/chosen-cover.png'})
    const pinned=await api(projectPath)
    assert.equal(pinned.cover_url,'/chosen-cover.png')
    assert.equal(pinned.auto_cover,undefined)
    const task=await api('/api/story/episodes/'+episode.id+'/exports','POST',{confirmExport:true})
    await api(shotPath+'/videos/'+next.id+'/current','PUT')
    let result=task
    for(let attempt=0;attempt<100&&['PENDING','RUNNING'].includes(result.status);attempt++){await new Promise(resolve=>setTimeout(resolve,100));result=await api('/api/story/jobs/'+task.id)}
    assert.equal(result.status,'DONE',result.error_message)
    assert.deepEqual(result.payload_json.videos,[{video_id:imported.id}])
    const output=path.join(directory,'media',path.basename(result.result_json.output_url)),bytes=await fs.readFile(output)
    assert.ok(bytes.length>1000);assert.equal(bytes.subarray(4,8).toString(),'ftyp')
    const {stderr}=await execute(ffmpeg,['-i',output,'-f','null','-'])
    assert.match(stderr,/Video: h264/);assert.match(stderr,/Audio: aac/)
    const volume=await execute(ffmpeg,['-i',output,'-af','volumedetect','-f','null','-']);const mean=Number(volume.stderr.match(/mean_volume: (-?[\d.]+)/)?.[1]);assert.ok(Number.isFinite(mean)&&mean>-50,'Original audio was lost')
    const subtitle=await fs.readFile(path.join(directory,'media',path.basename(result.result_json.subtitle_url)),'utf8');assert.match(subtitle,/甲：出发/)
    assert.equal((await api('/api/story/episodes/'+episode.id)).latest_export.id,task.id)
  }finally{await app.close();await fs.rm(directory,{recursive:true,force:true})}
})

test('storyboard preview exports stills, a timed insert, audio and a white tail without a film export',async()=>{
  const directory=await fs.mkdtemp(path.join(tmpdir(),'story-preview-test-'))
  const app=await startServer({directory,staticDirectory:directory,ffmpeg})
  async function api(url,method='GET',data) {
    const response=await fetch(app.origin+url,{method,headers:{Cookie:'framemark_desktop_session='+app.secret,...(data instanceof FormData?{}:{'Content-Type':'application/json'})},body:data instanceof FormData?data:data?JSON.stringify(data):undefined})
    const result=await response.json()
    assert.equal(response.status,200,JSON.stringify(result))
    return result
  }
  async function upload(name,type,source,options) {
    const filename=path.join(directory,name)
    await execute(ffmpeg,['-v','error','-f','lavfi','-i',source,...options,filename])
    const form=new FormData()
    form.set('file',new Blob([await fs.readFile(filename)],{type}),name)
    return api('/api/story/media/uploads','POST',form)
  }
  try {
    const episode=await api('/api/story/projects','POST',{title:'分镜预演',aspectRatio:'9:16'})
    const episodePath='/api/story/episodes/'+episode.id
    await api(episodePath+'/scripts/analyze','POST',{content:'甲：出发。\n\n乙走进城门。'})
    const [first,second]=(await api(episodePath)).segments
    await api('/api/story/segments/'+first.id,'PATCH',{durationSeconds:1})
    await api('/api/story/segments/'+second.id,'PATCH',{durationSeconds:0.5})
    const base=await upload('base.png','image/png','color=red:s=120x214',['-frames:v','1','-threads','1'])
    const insert=await upload('insert.png','image/png','color=blue:s=120x214',['-frames:v','1','-threads','1'])
    const audio=await upload('audio.wav','audio/wav','sine=frequency=440:sample_rate=48000:d=1',[])
    const frame={id:base.id,url:base.url,sourceSegmentId:first.id,sourceSegmentIndex:1,timeSeconds:0.2}
    const shotPath='/api/story/segments/'+second.id
    await api(shotPath+'/video-settings','PATCH',{previousFrames:[frame],previousFrameAssetIds:[frame.id],continuityMode:'REFERENCE'})
    assert.deepEqual((await api(episodePath)).segments[1].video_settings_json.previousFrames,[frame])
    const prompt=comicH3Prompt('Keep the location from <Picture 1> as the subject moves.',1)
    const prepared=await api(shotPath+'/video-prompt-preview','POST',{
      modelName:'FrameMark-H3-Q3',durationSeconds:5,continuityMode:'REFERENCE',previousFrameAssetIds:[base.id],prompt,
    })
    assert.equal(prepared.prompt,prompt)
    assert.deepEqual(prepared.references.map(({url,role})=>({url,role})),[{url:base.url,role:'location'}])
    const sourcePrompt='镜头固定，保持 <Picture 1> 的环境和光线。'
    const original=await api(shotPath+'/video-prompt-preview','POST',{
      modelName:'FrameMark-H3-Q3',durationSeconds:5,continuityMode:'REFERENCE',previousFrameAssetIds:[base.id],prompt:sourcePrompt,
    })
    assert.deepEqual(original,{...prepared,prompt:sourcePrompt})
    await api(episodePath+'/workbench','PUT',{revision:0,data:{
      images:{['storyboard:'+first.id]:{url:base.url}},
      storyboardPreview:{whiteout:true,shots:{[first.id]:{cut:0.5,insert:{url:insert.url},audio:{url:audio.url}}}},
    }})
    let task=await api(episodePath+'/storyboard-previews','POST',{subtitles:true})
    for(let attempt=0;attempt<100&&['PENDING','RUNNING'].includes(task.status);attempt++){
      await new Promise(resolve=>setTimeout(resolve,100))
      task=await api('/api/story/jobs/'+task.id)
    }
    assert.equal(task.status,'DONE',task.error_message)
    assert.equal((await api(episodePath)).latest_export,null)
    const output=path.join(directory,'media',path.basename(task.result_json.output_url))
    async function pixel(time) {
      const {stdout}=await execute(ffmpeg,['-v','error','-ss',time,'-i',output,'-frames:v','1','-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{encoding:'buffer'})
      return [...stdout]
    }
    const [red,blue,black,white]=await Promise.all(['0.2','0.7','1.2','1.7'].map(pixel))
    assert.ok(red[0]>200 && red[2]<25,red)
    assert.ok(blue[2]>200 && blue[0]<25,blue)
    assert.ok(black.length===3 && black.every(channel=>channel<10),black)
    assert.ok(white.length===3 && white.every(channel=>channel>240),white)
    const {stderr}=await execute(ffmpeg,['-i',output,'-t','0.8','-af','volumedetect','-f','null','-'])
    assert.match(stderr,/Video: h264.*480x854/)
    assert.ok(Number(stderr.match(/mean_volume: (-?[\d.]+)/)?.[1])>-50,'Preview audio was lost')
    const subtitle=await fs.readFile(path.join(directory,'media',path.basename(task.result_json.subtitle_url)),'utf8')
    assert.match(subtitle,/00:00:00,000 --> 00:00:01,000\n甲：出发。/)

    const imagePath=episodePath+'/workbench/images/'+second.id
    await api(imagePath,'POST',{kind:'frame',mediaId:base.id,useCurrentFrame:true})
    await api(shotPath+'/video-settings','PATCH',{
      continuityMode:'STRICT_FIRST_FRAME',firstFrameKey:'current',firstFrameUrl:base.url,
    })
    const replacement=await api(imagePath,'POST',{kind:'frame',mediaId:insert.id,expectedUrl:base.url,useCurrentFrame:true})
    assert.equal(replacement.video_settings_json.first_frame_url,insert.url)
    const prepare=useCurrentFrame=>api(shotPath+'/video-prompt-preview','POST',{
      modelName:'FrameMark-H3-Q3',durationSeconds:5,continuityMode:'REFERENCE',previousFrameAssetIds:[base.id],
      useCurrentFrame,prompt:comicH3Prompt('Keep the station visible.',useCurrentFrame ? 2 : 1),
    })
    assert.deepEqual((await prepare(true)).references.map(item=>item.url),[base.url,insert.url])
    await api(imagePath,'POST',{kind:'frame',mediaId:null,expectedUrl:insert.url})
    const cleared=(await api(episodePath)).segments[1]
    assert.equal(cleared.frame_url,'')
    assert.equal(cleared.video_settings_json.first_frame_url,'')
    assert.equal(cleared.video_settings_json.first_frame_key,'')
    assert.equal(cleared.video_settings_json.use_current_frame,false)
    assert.equal(cleared.video_settings_json.continuity_mode,'REFERENCE')
    assert.deepEqual((await prepare(false)).references.map(item=>item.url),[base.url])
  } finally {
    await app.close()
    await fs.rm(directory,{recursive:true,force:true})
  }
})
