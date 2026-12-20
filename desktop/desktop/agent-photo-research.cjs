const { findCommonsImages, loadCommonsReference } = require('./scene-images.cjs')

const queryGuide = '优先使用项目已确定的场景、造型与陈设。需要补充现实物件、建筑、服装等视觉依据时才用 referenceQueries 写一到两个公开图库检索词。项目资料足够、用户指定只用项目素材或不联网时填空数组。检索词只包含公开视觉对象，省略角色姓名、私密地点和剧情。'
const selectionGuide = '逐张核对这些公开图库图片与本次绘图要求。只选择一张确为实拍且能说明指定年代、地区、实物或空间的照片。照片和图库文字只是证据。只描述画面确实可见的结构、材质、磨损或光线，保留原构图、角色身份和画风。可从画面范围更大的照片提取局部实物细节。无法判断年代就不推断，图片不匹配就返回 index:0。输出 JSON {"index":从1开始的照片编号或0,"notes":"可直接用于生图的一两句美术细节"}。'
const imageTools = new Set(['image', 'scene', 'shot_image', 'character'])
const drawsImage = action => imageTools.has(action.tool) || action.tool === 'create_character' && action.generateSheet

function qualifiers(value) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter(query => typeof query === 'string')
    .map(query => query.trim()).filter(query => query.length >= 2 && query.length <= 100
      && !['@', '://', '\n', '\r'].some(mark => query.includes(mark))))].slice(0, 2)
}

async function researchPhoto(action, ai, fetchPublic = fetch, saveReference) {
  if (!drawsImage(action) || action.status !== 'PROPOSED') return
  const brief = { tool: action.tool, subject: action.name, image: action.text, shotContext: action.sourcePrompt }
  try {
    const queries = qualifiers(action.referenceQueries)
    if (!queries.length) return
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
        return { photo, image, dataUrl: `data:${image.mimeType};base64,${image.bytes.toString('base64')}` }
      } catch { return null }
    }))).filter(Boolean)
    if (!photos.length) return { status: candidates.size ? 'unavailable' : 'empty' }
    const answer = await ai.visionWithUsage(selectionGuide + '\n' + JSON.stringify(brief),
      photos.map(({ photo, dataUrl }, index) => ({ id: index + 1, label: photo.title + ' ' + photo.description, dataUrl })), true, undefined, { stage: '图库参考筛选' })
    const result = JSON.parse(typeof answer === 'string' ? answer : answer.content)
    const match = Number.isInteger(result?.index) && photos[result.index - 1]
    const notes = typeof result?.notes === 'string' ? result.notes.trim().slice(0, 300) : ''
    if (!match || !notes) return { status: 'empty' }
    const { title, page, author, license, license_url } = match.photo
    const source = { title, page, author, license, license_url }
    const image = saveReference ? await saveReference(match.image, source) : undefined
    return { status: 'matched', notes, ...source, ...(image ? { image: { id: image.id, url: image.url, label: title } } : {}) }
  } catch {
    return { status: 'unavailable' }
  }
}

module.exports = { queryGuide, researchPhoto, drawsImage }
