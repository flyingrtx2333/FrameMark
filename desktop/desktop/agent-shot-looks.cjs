const { characterReferenceUrl } = require('./character-reference.mjs')
const { readStoryboardJson } = require('./storyboard.cjs')

// A take can use a different costume from the project default. Compare the
// actual single-person inputs where possible, including their small details.
function optionsFor(person) {
  const distinct = new Map()
  for (const look of person.looks || []) {
    const url = look.full_body_url || characterReferenceUrl(look)
    if (url && !distinct.has(url)) distinct.set(url,{url,lookId:look.id,name:look.name,description:look.description})
  }
  const url = person.video_identity_url || person.full_body_url || characterReferenceUrl(person)
  if (url && !distinct.has(url)) distinct.set(url,{url,lookId:null,name:'当前定装',description:person.description})
  return [...distinct.values()]
}

async function selectShotLooks({shot,cast,source,instruction,previous,next,writeDirection,signal}) {
  const choices = []
  for (const person of cast) {
    if (person.role_type==='EXTRA' || shot.character_look_ids?.[person.id] || !person.looks?.length) continue
    const options = optionsFor(person)
    if (!options.length || (options.length===1 && (person.video_identity_url || characterReferenceUrl(person)))) continue
    let best
    // The vision service accepts at most twelve images. Retain the previous
    // winner in later batches so a large wardrobe is not silently truncated.
    while (options.length) {
      const group = best ? [best,...options.splice(0,11)] : options.splice(0,12)
      const images = group.map(({url,name},i)=>({url,label:'造型 '+(i+1)+' · '+name}))
      const prompt = [
        '你是场记。按本镜的时间点、场地、人物状态与情节选择一张实际要交给摄影机的角色定装。逐张查图，名称和档案只辅助定位。比较脸、材质、发型、衣服受力和剧情道具是否在正确的时刻出现。区分角色同一身份的不同阶段，保留已经明确的造型变化。',
        '选最符合本镜的图，细小的临时表情或姿势可以重新表演。若每张图都与本镜明确必需的身份、服装或情节配件冲突，choice 填 0，说明具体缺什么。只返回 JSON {"choice":从1开始的图号或0,"reason":"一句简短可见依据"}。',
        JSON.stringify({角色:person.extracted_name,上镜:previous,本镜:source,下镜:next,本轮要求:instruction,
          备选:group.map(({name,description},i)=>({图号:i+1,name,description:description?.slice(0,500)}))}),
      ].join('\n')
      let seen = []
      const result = readStoryboardJson(await writeDirection(prompt,images,{signal,detail:'high',onImageInput:labels=>{seen=labels}}))
      if (!images.every(image=>seen.includes(image.label)) || !Number.isInteger(result?.choice)
        || result.choice<0 || result.choice>group.length) throw new Error(person.extracted_name+' 的造型未核对完整')
      best = group[result.choice-1]
      if (!best && !options.length) throw new Error(person.extracted_name+' 缺少相符造型：'+(String(result.reason || '').slice(0,120) || '请补充定装图'))
    }
    choices.push({castId:person.id,lookId:best.lookId,name:person.extracted_name,look:best.name,url:best.url})
  }
  return choices
}

function withShotLooks(shot,choices,cast) {
  if (!choices?.length) return shot
  const ids = {...shot.character_look_ids}
  for (const choice of choices) {
    const person = cast.find(item=>item.id===choice.castId)
    if (!person || (ids[person.id] && ids[person.id]!==choice.lookId)
      || !optionsFor(person).some(item=>item.lookId===choice.lookId && item.url===choice.url)) {
      throw Object.assign(new Error(choice.name+' 的定装已更改，请重新核对'),{status:409})
    }
    if (choice.lookId) ids[person.id]=choice.lookId
  }
  return {...shot,character_look_ids:ids}
}

// Older local takes only recorded image URLs. Match by the exact saved asset,
// never by a substring of a character name or by the current default costume.
function takePortrait(video, person) {
  const refs = video.reference_assets_json || []
  const ref = refs.find(item=>item.purpose==='character' &&
    (item.cast_id ? item.cast_id===person.id : item.name===person.extracted_name))
  const urls = ref ? [ref.url] : video.request_json?.referenceImageUrls || []
  const look = person.looks?.find(item=>urls.some(url=>url && (item.full_body_url===url || characterReferenceUrl(item)===url)))
  const url = ref?.url || (look && urls.find(u=>u===look.full_body_url || u===characterReferenceUrl(look)))
  if (!url) return null
  return {id:person.id,name:person.extracted_name,url,look:ref?.look_name || look?.name,
    description:ref?.description || look?.description || (!person.look_name ? person.description : undefined),
    imageStyle:ref?.image_style || person.image_style}
}

module.exports = {selectShotLooks,withShotLooks,takePortrait}
