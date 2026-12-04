import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { renderScene } = createRequire(import.meta.url)('../desktop/scene-images.cjs')
const scene = {name:'春熙路',description:'成都春熙路夜景',instruction:'保留步行街透视',style:'日系动画电影，赛璐璐块面',aspectRatio:'16:9',update() {}}

test('scene drawing and editing keep the project style, layout and intended orientation', async () => {
  const ai = {
    text: async () => JSON.stringify({look:'霓虹夜景',query:''}),
    image: async (prompt, input) => ({prompt,input}),
  }
  const drawn = await renderScene({...scene,ai})
  assert.equal(drawn.method,'DRAW')
  assert.match(drawn.prompt,/日系动画电影.*赛璐璐块面/)
  assert.equal(drawn.media.input.size,'1536x1024')
  const reference = {bytes:Buffer.from('image'),mimeType:'image/png',filename:'scene.png'}
  const edited = await renderScene({...scene,ai,reference,source:{reference_version_id:'original'},aspectRatio:'9:16'})
  assert.equal(edited.method,'EDIT')
  assert.equal(edited.media.input.reference,reference)
  assert.equal(edited.media.input.size,'1024x1536')
  assert.match(edited.prompt,/锁定街道、建筑、机位和地标位置/)
})

test('public reference selection records attribution and falls back to drawing when offline', async () => {
  const calls = []
  const page = 'https://commons.wikimedia.org/wiki/File:Spring_Road.jpg'
  const referenceUrl = 'https://upload.wikimedia.org/wikipedia/commons/thumb/Spring_Road.jpg'
  const licenseUrl = 'https://creativecommons.org/licenses/by/4.0/'
  const ai = {
    text: async prompt => JSON.stringify(prompt.startsWith('从公共图库') ? {index:1} : {look:'夜景',query:'Chunxi Road Chengdu'}),
    image: async (prompt,input) => ({prompt,input}),
  }
  const fetchPublic = async address => {
    calls.push(address)
    if (address === referenceUrl) return new Response('reference-bytes',{headers:{'Content-Type':'image/jpeg'}})
    return Response.json({query:{pages:{
      1:{title:'File:Spring Road.jpg',imageinfo:[{
        mime:'image/jpeg',descriptionurl:page,thumburl:referenceUrl,extmetadata:{
          Artist:{value:'<a>Photographer</a>'},LicenseShortName:{value:'CC BY 4.0'},LicenseUrl:{value:licenseUrl},
        },
      }]},
    }}})
  }
  const result = await renderScene({...scene,ai,fetchPublic})
  assert.equal(result.method,'SEARCH_EDIT')
  assert.equal(result.source.author,'Photographer')
  assert.equal(result.source.page,page)
  assert.equal(result.source.license_url,licenseUrl)
  assert.equal(result.media.input.reference.bytes.toString(),'reference-bytes')
  assert.equal(new URL(calls[0]).searchParams.get('gsrsearch'),'Chunxi Road Chengdu')
  const fallback = await renderScene({...scene,ai,fetchPublic:async()=>{throw new Error('offline')}})
  assert.equal(fallback.method,'DRAW')
})
