import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url),{startServer}=require('../desktop/server.cjs')

test('local projects, library, shots and backup survive a real database restart',async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'framemark-desktop-test-'))
  let app=await startServer({directory,staticDirectory:directory})
  const api=async(url,method='GET',data)=>{
    const response=await fetch(app.origin+url,{method,headers:{Cookie:'framemark_desktop_session='+app.secret,...(data instanceof FormData?{}:{'Content-Type':'application/json'})},body:data instanceof FormData?data:data?JSON.stringify(data):undefined})
    const result=await response.json();if(!response.ok)throw new Error(response.status+': '+result.detail);return result
  }
  try {
    assert.equal((await fetch(app.origin+'/api/story/projects')).status,401)
    assert.equal((await fetch(app.origin+'/api/story/projects',{headers:{Cookie:'framemark_desktop_session='+app.secret,Origin:'https://example.com'}})).status,403)
    const episode=await api('/api/story/projects','POST',{title:'本地持久化验收',entryMode:'IMPORT',aspectRatio:'16:9'})
    const script='场次1：城门 夜\n甲：出发。\n\n乙走向城门。\n\n场次2：城墙 日\n甲：到了。'
    await api('/api/story/episodes/'+episode.id+'/script','PUT',{content:script})
    const result=await api('/api/story/episodes/'+episode.id+'/scripts/analyze','POST',{content:script,segmentDurationSeconds:6})
    assert.equal(result.status,'DONE');assert.equal(result.result_json.method,'LOCAL_PARAGRAPHS')
    const parsed=await api('/api/story/episodes/'+episode.id)
    assert.equal(parsed.segments.length,3);assert.equal(parsed.script,script);assert.equal(parsed.segments[2].scene_order,2)
    const character=await api('/api/story/characters','POST',{name:'甲',identityPrompt:'蓝衣青年',roleType:'MAJOR'})
    const form=new FormData();form.set('file',new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64')],{type:'image/png'}),'role.png')
    const media=await api('/api/story/media/uploads?asset_type=character_face','POST',form)
    await api('/api/story/character-versions/'+character.versions[0].id,'PATCH',{faceUrl:media.url})
    const cast=await api('/api/story/projects/'+episode.project.id+'/cast','POST',{name:'甲',characterVersionId:character.versions[0].id})
    await api('/api/story/segments/'+parsed.segments[0].id+'/characters','PUT',{projectCharacterId:cast.id})
    const [firstShot, secondShot, thirdShot] = parsed.segments
    const framePath = '/api/story/episodes/'+episode.id+'/workbench/images/'
    await api(framePath+firstShot.id, 'POST', {kind:'frame',mediaId:media.id})
    const firstScene = await api('/api/story/segments/'+firstShot.id+'/scene', 'PUT', {mediaId:media.id})
    await api('/api/story/episodes/'+episode.id+'/segment-scenes', 'PUT', {segmentIds:[firstShot.id,secondShot.id],mediaId:media.id})
    const sceneLibrary = await api('/api/story/scene-library')
    assert.equal(sceneLibrary.length, 1)
    const {items} = await api('/api/story/assets?category=shot-image')
    const sceneImage = items.find(item => item.category === 'scene')
    const frameImage = items.find(item => item.category === 'frame')
    assert.equal(sceneImage.id, firstScene.scene_version_id)
    assert.deepEqual(sceneImage.project_ids, [episode.project.id])
    assert.equal(sceneImage.media_id, frameImage.media_id)
    assert.equal(sceneImage.url, frameImage.url)
    await api(framePath+secondShot.id, 'POST', {kind:'frame',mediaId:sceneImage.media_id})
    const firstVideo = app.store.put('video', {segment_id:firstShot.id,status:'SUCCEEDED',output_url:'/media/shot.mp4'}, firstShot.id)
    app.domain.saveSegment(firstShot.id, {currentVideoId:firstVideo.id})
    const firstBefore = app.store.get(firstShot.id)
    const orderPath = '/api/story/episodes/'+episode.id+'/segments/order'
    const expectedOrder = [firstShot.id, secondShot.id, thirdShot.id]
    const segmentIds = [secondShot.id, thirdShot.id, firstShot.id]
    await assert.rejects(() => api(orderPath,'PUT',{segmentIds:[firstShot.id,firstShot.id,thirdShot.id],expectedOrder}), /422/)
    const reordered = await api(orderPath,'PUT',{segmentIds,expectedOrder})
    assert.deepEqual(reordered.segments.map(shot => [shot.id,shot.segment_index]), segmentIds.map((id,index) => [id,index+1]))
    const firstAfter = app.store.get(firstShot.id)
    assert.deepEqual({...firstAfter,segment_index:firstBefore.segment_index,updated_at:firstBefore.updated_at},firstBefore)
    assert.equal(reordered.segments[2].video.id,firstVideo.id)
    assert.equal(reordered.segments[1].scene_order,2)
    assert.deepEqual(await api(orderPath,'PUT',{segmentIds,expectedOrder}),reordered)
    await assert.rejects(() => api(orderPath,'PUT',{segmentIds:expectedOrder,expectedOrder}), /409/)
    assert.equal(app.store.list('revision',episode.id).filter(item=>item.label==='调整分镜顺序前').length,1)
    await api('/api/story/episodes/'+episode.id+'/workbench','PUT',{revision:0,data:{props:[{id:'prop-1',name:'长剑'}]}})
    const projectPath='/api/story/projects/'+episode.project.id
    assert.equal((await api(projectPath,'PATCH',{status:'COMPLETED'})).status,'COMPLETED')
    await app.close();app=await startServer({directory,staticDirectory:directory})
    assert.equal((await api('/api/story/projects'))[0].status,'COMPLETED')
    assert.equal((await api(projectPath,'PATCH',{status:'APPROVED'})).status,'APPROVED')
    const reopened=await api('/api/story/episodes/'+episode.id)
    assert.deepEqual(reopened.segments.map(shot=>shot.id),segmentIds)
    assert.equal(reopened.script,script);assert.equal(reopened.segments[2].characters[0].face_url,media.url)
    assert.equal(reopened.segments[0].scene_version_id, sceneImage.id)
    assert.equal(reopened.segments[0].frame_url, sceneImage.url)
    assert.equal((await api('/api/story/episodes/'+episode.id+'/workbench')).data.props[0].name,'长剑')
    assert.equal((await fetch(app.origin+media.url,{headers:{Cookie:'framemark_desktop_session='+app.secret,Range:'bytes=0-7'}})).status,206)
    await assert.rejects(()=>api('/api/story/segments/'+parsed.segments[0].id+'/videos','POST',{prompt:'测试'}),/先在 AI 接口/)
    const revision=await api('/api/story/episodes/'+episode.id+'/workbench/history','POST',{scope:'shots',label:'镜头快照'})
    await api('/api/story/segments/'+parsed.segments[0].id,'PATCH',{videoPrompt:'修改后的镜头'})
    await api('/api/story/episodes/'+episode.id+'/workbench/history/'+revision.id+'/restore','POST',{})
    assert.equal((await api('/api/story/episodes/'+episode.id)).segments.find(shot=>shot.id===firstShot.id).video_prompt,firstShot.video_prompt)
    const copied=await api('/api/story/segments/'+parsed.segments[0].id+'/copy','POST',{})
    assert.notEqual(copied.id,episode.id);assert.equal(copied.video_prompt,parsed.segments[0].video_prompt)
    assert.equal((await api('/api/story/episodes/'+episode.id)).segments.length,4)
    const backup=await api('/api/local/backup');assert.equal(backup.format,'framemark-desktop');assert.equal(backup.media.length,1)
    assert.equal(JSON.stringify(backup).includes('apiKey'),false)
    await assert.rejects(()=>api('/api/local/restore','POST',{backup}),/确认/)
    await assert.rejects(()=>api('/api/local/restore','POST',{confirm:true,backup:{...backup,media:[{name:'../bad.png',content:''}]}}),/备份素材无效/)
    await api('/api/story/projects/'+episode.project.id,'DELETE')
    assert.equal((await api('/api/story/projects')).length,0)
    assert.equal(app.store.list('workbench').length,0)
    await api('/api/local/restore','POST',{confirm:true,backup})
    assert.equal((await api('/api/story/episodes/'+episode.id)).script,script)
  }finally{await app.close();await rm(directory,{recursive:true,force:true})}
})
