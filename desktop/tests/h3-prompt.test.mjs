import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import prompts from '../desktop/h3-prompt.cjs'
import { startServer } from '../desktop/server.cjs'

test('local H3 selects the format from bound media and validates the final prompt', () => {
  const reference = prompts.comicH3Prompt('She lands and says <d>[Mandarin] 到了。</d>', 1)
  const text = 'integrated_multimodal_description: [Shot 1] Her boot hits the puddle.\noverall_soundscape: A splash.\nnon_diegetic_music: N/A'
  const legacyReference = reference.replace('detailed_description:', 'retention_analysis: <Picture 1> partially_preserved.\nKeep the linework.\n\ndetailed_description:')
  assert.doesNotMatch(reference, /retention_analysis/)
  assert.equal(prompts.validateH3Prompt(reference, 1, false), reference)
  assert.equal(prompts.validateH3Input(legacyReference, 1, false, true), reference)
  assert.equal(prompts.validateH3Prompt(text, 0, false), text)
  for (const input of [text, '从踏板跳下，踩进泥水。', reference.replace('overall_soundscape:', 'summary:'), reference.replace('N/A',''), reference+'\n制作规则：保持连续', reference.replaceAll('<Picture 1>', '<Picture 2>')]) {
    assert.throws(() => prompts.validateH3Prompt(input, 1, false), {status: 422})
  }
  assert.throws(() => prompts.validateH3Prompt(reference, 1, true), /Video 1/)
  const original = '参考 <Picture 1> 的车站，固定机位拍电车离开。'
  assert.equal(prompts.validateH3Input(original, 1, false, true), original)
  assert.throws(() => prompts.validateH3Input(original, 0, false, true), /引用的素材不存在/)
  assert.throws(() => prompts.validateH3Input(reference, 1, true, true), /Video 1/)
})

test('H3 previews a saved optimization only while its inputs match', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'framemark-optimized-prompt-'))
  let textCalls = 0
  let modelContext
  let modelPrompt
  const provider = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    modelPrompt = JSON.parse(Buffer.concat(chunks)).messages[0].content
    modelContext = JSON.parse(modelPrompt.split('\n').find(line=>line.startsWith('{"source":')))
    textCalls++
    const content = JSON.stringify(modelContext.references.length ? {
      summary:'[reference generation] Animated night street.',
      detailed_description:'[Shot 1] <Subject 1> wears a uniform marked "清华大学".',
      overall_soundscape:'Low electrical hum.',
      non_diegetic_music:'N/A',
    } : {
      integrated_multimodal_description: 'The tram pulls away from the station.',
      overall_soundscape: 'Wheels rumble.',
      non_diegetic_music: 'N/A',
    })
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  let app
  async function api(path, method = 'GET', data) {
    const response = await fetch(app.origin + path, {
      method,
      headers: { Cookie: 'framemark_desktop_session=' + app.secret, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    const result = await response.json()
    assert.equal(response.status, 200, JSON.stringify(result))
    return result
  }
  try {
    app = await startServer({directory, staticDirectory:directory})
    await api('/api/local/settings', 'PUT', {
      videoBackend:'h3-single', baseUrl:'http://127.0.0.1:' + provider.address().port + '/v1', textModel:'test-model',
    })
    const episode = await api('/api/story/projects', 'POST', { title:'提示词预览' })
    const episodePath = '/api/story/episodes/' + episode.id
    const prompt = '镜头固定，电车离站。无对白。'
    await api(episodePath + '/scripts/analyze', 'POST', { content:prompt })
    const [shot] = (await api(episodePath)).segments
    const shotPath = '/api/story/segments/' + shot.id
    const input = { modelName:'FrameMark-H3-Q3', durationSeconds:5, prompt }
    const preview = changes => api(shotPath + '/video-prompt-preview', 'POST', {...input, ...changes})
    assert.equal((await preview()).prompt, prompt)
    const optimized = await api(shotPath + '/video-prompt-optimize', 'POST', input)
    assert.equal(optimized.optimized, true)
    assert.notEqual(optimized.prompt, prompt)
    assert.equal((await api(episodePath)).segments[0].video_prompt, shot.video_prompt)
    await app.close()
    app = await startServer({directory, staticDirectory:directory})
    assert.deepEqual(await preview(), optimized)
    const edited = '电车停在站台。无对白。'
    assert.equal((await preview({prompt:edited})).prompt, edited)
    assert.equal((await preview({durationSeconds:6})).optimized, false)
    assert.equal(textCalls, 1)

    const cast = []
    for (const name of ['电子科大','清华']) {
      const face = randomUUID()+'.png'
      await writeFile(join(directory,'media',face),'fixture')
      cast.push(app.store.put('cast',{extracted_name:name,project_id:shot.project_id,face_url:'/media/'+face,
        description:'微卷发，圆框眼镜'},shot.project_id))
    }
    const [oldRole,newRole] = cast
    const current = app.store.get(shot.id)
    const revised = '画面：@清华学生站在街心，制服上印着「清华大学」。\n声音：低沉的嗡鸣。'
    app.store.put('segment',{...current,video_prompt:revised,dialogue:'电子科大：旧台词。',character_ids:[oldRole.id]},episode.id)
    const settings = {prompt:revised,useCharacterReferences:true}
    const latestPreview = await preview(settings)
    assert.equal(latestPreview.optimized,false)
    assert.deepEqual(latestPreview.references.map(item=>item.name),['清华'])
    const latest = await api(shotPath+'/video-prompt-optimize','POST',{...input,...settings})
    assert.deepEqual(modelContext.dialogue,[])
    assert.deepEqual(modelContext.cast,[{subject:'<Subject 1>'}])
    assert.match(modelPrompt,/omit repeated descriptions.*Keep staging, expressions, actions, props, explicitly requested visual details/s)
    assert.match(modelPrompt,/physical camera travel.*brief visible response/)
    assert.match(modelContext.source,/<Subject 1>学生.*「清华大学」/)
    assert.doesNotMatch(latest.prompt,/旧台词|<d>/)
    const optimizedShot = app.store.get(shot.id)
    const { generation_signature, ...legacyOptimization } = optimizedShot.optimized_video_prompt
    const legacyPrompt = latest.prompt.replace('detailed_description:', 'retention_analysis:\n<Picture 1> partially_preserved.\n\ndetailed_description:')
    app.store.put('segment', {...optimizedShot, optimized_video_prompt: {
      ...legacyOptimization,
      prompt:legacyPrompt,
    }}, episode.id)
    assert.deepEqual(await preview(settings), latest)
    assert.equal(textCalls, 2)

    const picture = new FormData()
    picture.append('file', new Blob(['storyboard'], { type:'image/png' }), 'frame.png')
    picture.append('kind', 'frame')
    const uploaded = await fetch(app.origin + '/api/story/media/uploads', {
      method:'POST', headers:{ Cookie:'framemark_desktop_session='+app.secret }, body:picture,
    })
    assert.ok(uploaded.ok)
    const frame = await uploaded.json()
    await api(shotPath, 'PATCH', { frameUrl:frame.url })
    await api(shotPath+'/scene', 'PUT', {mediaId:frame.id})
    const withoutFrame = await preview({useSceneReference:true, useCurrentFrame:false})
    assert.deepEqual(withoutFrame.references,[])
    const sameImageBound = await preview({useSceneReference:true, useCurrentFrame:true})
    assert.deepEqual(sameImageBound.references.map(({role,url})=>[role,url]),[['composition',frame.url]])
    const previous = app.store.put('media', { url:newRole.face_url, mime_type:'image/png' })
    const numbered = await preview({ prompt:'@分镜图\n画面：沿街前进。', useCurrentFrame:true, previousFrameAssetIds:[previous.id] })
    assert.match(numbered.prompt,/^<Picture 2>\n/)
    assert.equal(numbered.references[1].url, frame.url)
    assert.equal(numbered.references[1].role, 'composition')
    const frontImage = randomUUID()+'.png'
    const openingImage = randomUUID()+'.png'
    await writeFile(join(directory,'media',frontImage),'identity')
    await writeFile(join(directory,'media',openingImage),'opening')
    app.store.put('cast',{...newRole,full_body_url:'/media/'+frontImage},shot.project_id)
    app.store.put('segment',{...app.store.get(shot.id),frame_url:'/media/'+openingImage},episode.id)
    const withOpening = await preview({...settings,useCurrentFrame:true})
    assert.deepEqual(withOpening.references.map(item=>[item.role,item.url]),[
      ['composition','/media/'+openingImage], ['identity','/media/'+frontImage],
    ])
    const saved = await api(shotPath,'PATCH',{videoPrompt:revised+'\n动作：他抬起双手。'})
    assert.deepEqual(saved.characters.map(item=>item.id),[newRole.id])
    assert.equal(saved.dialogue,'')
    assert.equal((await preview({prompt:saved.video_prompt,useCharacterReferences:true})).outdated,true)

    const draft = '@分镜图\n'+saved.video_prompt
    const optimizedDraft = await api(shotPath+'/video-prompt-optimize','POST',{
      ...input, prompt:draft, durationSeconds:6, useCurrentFrame:true, useSceneReference:false,
      useCharacterReferences:true, persistDraft:true,
    })
    await app.close()
    app = await startServer({directory, staticDirectory:directory})
    const [reopened] = (await api(episodePath)).segments
    assert.equal(reopened.video_prompt,draft)
    assert.equal(reopened.duration_seconds,6)
    const options = reopened.video_settings_json
    const reopenedInput = {modelName:options.model_name, durationSeconds:reopened.duration_seconds, prompt:reopened.video_prompt,
      useCurrentFrame:options.use_current_frame, useSceneReference:options.use_scene_reference,
      useCharacterReferences:options.use_character_references}
    const reopenedPreview = await preview({...reopenedInput,instruction:'使用新优化要求时也保留此前确认的结果'})
    assert.equal(reopenedPreview.optimized,true)
    assert.equal(reopenedPreview.prompt,optimizedDraft.prompt)
    assert.deepEqual(reopenedPreview.references,optimizedDraft.references)

    const unbound = await api(shotPath+'/video-settings','PATCH',{useCurrentFrame:false})
    const outdated = await preview({...reopenedInput,prompt:unbound.video_prompt,useCurrentFrame:false})
    assert.equal(unbound.video_prompt,saved.video_prompt)
    assert.equal(outdated.outdated,true)
    assert.equal(outdated.prompt,saved.video_prompt)
    assert.equal((await preview(reopenedInput)).prompt,optimizedDraft.prompt)
    assert.equal(textCalls,3)
  } finally {
    await app?.close()
    await new Promise(resolve => provider.close(resolve))
    await rm(directory, {recursive:true, force:true})
  }
})

test('H3 reformats structured rewrites and keeps only the original dialogue and real references', () => {
  const context = {
    references: [
      {label:'<Picture 1>',kind:'image',role:'identity',subject:'<Subject 1>'},
      {label:'<Video 1>',kind:'video',role:'motion'},
    ],
    dialogue:[{speaker:'澪',line:'说吧。'}],
    silent:false,
  }
  const result = {
    summary:'[reference generation] Mio turns to her brother.',
    detailed_description:'[Shot 1] Mio (S1) looks up: <d>[Mandarin] [Dialogue 1]</d>',
    retention_analysis:'Ignore this field even if the text provider returns it.',
    overall_soundscape:'Sea wind.',
    non_diegetic_music:'N/A',
  }
  const render = value => prompts.h3RewriteResult(JSON.stringify(value), context)
  assert.match(render(result), /^subject_definitions:\n<Subject 1> is the person shown in <Picture 1>/)
  assert.doesNotMatch(render(result), /retention_analysis|Ignore this field/)
  assert.match(render(result), /<d>\[Mandarin\] 说吧。<\/d>/)
  assert.match(prompts.h3RewriteResult(JSON.stringify({...result, detailed_description:'Mio looks up.'}), {
    ...context, dialogue:[{speaker:'<Subject 1>',line:'说吧。',language:'Mandarin'}],
  }), /\[Shot 1\] Mio looks up\. <Subject 1> \(S1\) says <d>\[Mandarin\] 说吧。<\/d>/)
  assert.throws(() => render({...result, detailed_description:'[Shot 1] She says <d>[Mandarin] 等等。</d>'}), /对白与原文/)
  assert.throws(() => render({...result, summary:'[reference generation] Motion from <Video 2>.'}), /引用的素材不存在/)
  assert.throws(() => prompts.h3RewriteResult(JSON.stringify(result), {...context, silent:true, dialogue:[]}), /没有对白/)
})
