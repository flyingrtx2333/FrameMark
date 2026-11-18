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
