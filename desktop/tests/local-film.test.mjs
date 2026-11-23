import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url),ffmpeg=require('ffmpeg-static'),execute=promisify(execFile),{startServer}=require('../desktop/server.cjs')
test('imported local video exports to an actual playable MP4 with audio',async()=>{
  const directory=await fs.mkdtemp(path.join(tmpdir(),'story-film-test-')),file=path.join(directory,'fixture.mp4')
  await execute(ffmpeg,['-y','-f','lavfi','-i','color=c=orange:s=320x180:r=30','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',file])
  const app=await startServer({directory,staticDirectory:directory,ffmpeg})
  const api=async(url,method='GET',data)=>{const response=await fetch(app.origin+url,{method,headers:{Cookie:'framemark_desktop_session='+app.secret,...(data instanceof FormData?{}:{'Content-Type':'application/json'})},body:data instanceof FormData?data:data?JSON.stringify(data):undefined});const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return result}
  try{
    const episode=await api('/api/story/projects','POST',{title:'本机视频导出'})
    await api('/api/story/episodes/'+episode.id+'/scripts/analyze','POST',{content:'场次1：庭院\n甲：出发。'})
    const parsed=await api('/api/story/episodes/'+episode.id)
    const form=new FormData();form.set('file',new Blob([await fs.readFile(file)],{type:'video/mp4'}),'fixture.mp4')
    const media=await api('/api/story/media/uploads','POST',form)
    await api('/api/story/segments/'+parsed.segments[0].id+'/external-videos','PUT',{outputUrl:media.url,durationSeconds:1})
    const task=await api('/api/story/episodes/'+episode.id+'/exports','POST',{confirmExport:true})
    let result=task
    for(let attempt=0;attempt<100&&['PENDING','RUNNING'].includes(result.status);attempt++){await new Promise(resolve=>setTimeout(resolve,100));result=await api('/api/story/jobs/'+task.id)}
    assert.equal(result.status,'DONE',result.error_message)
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
  } finally {
    await app.close()
    await fs.rm(directory,{recursive:true,force:true})
  }
})
