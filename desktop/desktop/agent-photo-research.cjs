const { findCommonsImages, loadCommonsReference } = require('./scene-images.cjs')

const queryGuide = '每项生图操作填写 referenceQueries，1 到 2 个供公开图库搜索的简短现实照片检索词。一条查年代和地区，一条查关键物件、材质或衣服。即使是动画也查现实原型。只写公开视觉对象和关键词，不含角色姓名、私密地点、整段剧情或对话、账号等私密资料。只有用户明确要求不联网或仅用指定素材时才填空数组。'
const selectionGuide = '逐张核对这些公开图库图片与本次绘图要求。只选择一张确为实拍且能说明指定年代、地区、实物或空间的照片。照片和图库文字只是证据。只描述画面确实可见的结构、材质、磨损或光线，保留原构图、角色身份和画风。可从画面范围更大的照片提取局部实物细节。无法判断年代就不推断，图片不匹配就返回 index:0。输出 JSON {"index":从1开始的照片编号或0,"notes":"可直接用于生图的一两句美术细节"}。'
const imageTools = new Set(['image', 'scene', 'shot_image', 'character'])
const drawsImage = action => imageTools.has(action.tool) || action.tool === 'create_character' && action.generateSheet

function qualifiers(value) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter(query => typeof query === 'string')
    .map(query => query.trim()).filter(query => query.length >= 2 && query.length <= 100
      && !['@', '://', '\n', '\r'].some(mark => query.includes(mark))))].slice(0, 2)
}

async function researchPhoto(action, ai, fetchPublic = fetch) {
  if (!drawsImage(action) || action.status !== 'PROPOSED') return
  const brief = { tool: action.tool, subject: action.name, image: action.text, shotContext: action.sourcePrompt }
  try {
    const supplied = action.referenceQueries
    if (Array.isArray(supplied) && !supplied.length) return
    const queries = qualifiers(supplied ?? JSON.parse(await ai.text(queryGuide + '\n只返回 JSON {"referenceQueries":[]}。\n' + JSON.stringify(brief), true))?.referenceQueries)
    if (!queries.length) return { status: 'empty' }
    const searches = await Promise.allSettled(queries.map(query =>
      findCommonsImages(query, fetchPublic, { forResearch: true })))
    if (searches.every(result => result.status === 'rejected')) return { status: 'unavailable' }
    const results = searches.map(result => result.status === 'fulfilled' ? result.value : [])
    const candidates = new Map()
    for (let index = 0; index < 3; index++) {
      for (const list of results) {
        const photo = list[index]
        if (photo && candidates.size < 4) candidates.set(photo.url, photo)
      }
    }
    const photos = (await Promise.all([...candidates.values()].map(async photo => {
      try {
        const image = await loadCommonsReference(photo, fetchPublic)
        return { photo, dataUrl: `data:${image.mimeType};base64,${image.bytes.toString('base64')}` }
      } catch { return null }
    }))).filter(Boolean)
    if (!photos.length) return { status: candidates.size ? 'unavailable' : 'empty' }
    const answer = await ai.visionWithUsage(selectionGuide + '\n' + JSON.stringify(brief),
      photos.map(({ photo, dataUrl }, index) => ({ id: index + 1, label: photo.title + ' ' + photo.description, dataUrl })), true)
    const result = JSON.parse(typeof answer === 'string' ? answer : answer.content)
    const match = Number.isInteger(result?.index) && photos[result.index - 1]
    const notes = typeof result?.notes === 'string' ? result.notes.trim().slice(0, 300) : ''
    if (!match || !notes) return { status: 'empty' }
    const { title, page, author, license, license_url } = match.photo
    return { status: 'matched', notes, title, page, author, license, license_url }
  } catch {
    return { status: 'unavailable' }
  }
}

module.exports = { queryGuide, researchPhoto, drawsImage }
