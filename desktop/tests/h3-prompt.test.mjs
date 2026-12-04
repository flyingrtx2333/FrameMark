import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import prompts from '../desktop/h3-prompt.cjs'
import { startServer } from '../desktop/server.cjs'

test('local H3 selects the format from bound media and validates the final prompt', () => {
  const reference = prompts.comicH3Prompt('She lands and says <d>[Mandarin] 到了。</d>', 1)
  const text = 'integrated_multimodal_description: [Shot 1] Her boot hits the puddle.\noverall_soundscape: A splash.\nnon_diegetic_music: N/A'
  assert.equal(prompts.validateH3Prompt(reference, 1, false), reference)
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
  const provider = createServer(async (request, response) => {
    for await (const _ of request) {}
    textCalls++
    const content = JSON.stringify({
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
    overall_soundscape:'Sea wind.',
    non_diegetic_music:'N/A',
  }
  const render = value => prompts.h3RewriteResult(JSON.stringify(value), context)
  assert.match(render(result), /^subject_definitions:\n<Subject 1> is the person shown in <Picture 1>/)
  assert.match(render(result), /<d>\[Mandarin\] 说吧。<\/d>/)
  assert.match(prompts.h3RewriteResult(JSON.stringify({...result, detailed_description:'Mio looks up.'}), {
    ...context, dialogue:[{speaker:'<Subject 1>',line:'说吧。',language:'Mandarin'}],
  }), /\[Shot 1\] Mio looks up\. <Subject 1> \(S1\) says <d>\[Mandarin\] 说吧。<\/d>/)
  assert.throws(() => render({...result, detailed_description:'[Shot 1] She says <d>[Mandarin] 等等。</d>'}), /对白与原文/)
  assert.throws(() => render({...result, summary:'[reference generation] Motion from <Video 2>.'}), /引用的素材不存在/)
  assert.throws(() => prompts.h3RewriteResult(JSON.stringify(result), {...context, silent:true, dialogue:[]}), /没有对白/)
})
