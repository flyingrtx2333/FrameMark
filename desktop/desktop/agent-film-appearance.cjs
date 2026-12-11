const path = require('node:path')
const { probeMedia, shotReviewFrames, shotStill } = require('./film.cjs')
const { readStoryboardJson } = require('./storyboard.cjs')

const imageOf = (bytes,label) => ({label,dataUrl:'data:image/jpeg;base64,'+bytes.toString('base64')})

async function selectScenePlate({filename,ffmpeg,writeDirection,shot,video,signal,arrivalBrief,detailOnly}) {
  const {duration} = await probeMedia(ffmpeg,filename)
  if (!duration) throw new Error('无法读取已选场景来源镜头')
  const times = [0.02,0.12,0.20,0.26,0.39,0.57,0.75,0.93].map(f => duration*f)
  const images = []
  for (const [i,seconds] of times.entries()) {
    signal.throwIfAborted()
    images.push(imageOf(await shotStill({filename,ffmpeg,seconds}),'取样 '+(i+1)+' · '+seconds.toFixed(2)+' 秒'))
  }
  const prompt = ['你是美术指导。从同一条已采用成片的实拍取样中，选一张能代表本场空间与光线的场景图。优先有地标、能看出道路走向且画面没有人物的全景。有人时可裁出足够大的纯环境区域。用全部取样核实描述。',
    arrivalBrief && '此图将用于另一镜运动的终点。按照下列本镜要求，只选能辨认该去向的环境局部。避开来源镜头的人物、无关道具和与去向不符的前景。描述裁取区域实际可见的内容。目标镜稿：'+arrivalBrief,
    '返回 JSON {"sample":1,"crop":[0,0,1,1],"description":"可见的地标、相对位置、材质、地面、光线天气，用两三句具体描述"}。crop 为归一化左、上、宽、高，完整画面用 [0,0,1,1]。',
    JSON.stringify({location:shot.location,source:video.source_prompt || shot.video_prompt})].join('\n')
  let seen = []
  const result = readStoryboardJson(await writeDirection(prompt,images,{signal,onImageInput:labels=>{seen=labels}}))
  const index = result?.sample-1
  if (!Number.isInteger(index) || !images[index] || !seen.includes(images[index].label) || !result.description?.trim()) throw new Error('未取得可核对的场景定帧')
  let crop = result.crop
  if (!Array.isArray(crop) || crop.length!==4 || crop[2]*crop[3]<0.16) throw new Error('场景取景范围不足')
  const seconds = times[index]
  let bytes = await shotStill({filename,ffmpeg,seconds,crop})
  let description = result.description.trim()
  if (detailOnly) {
    const take = imageOf(bytes,'来源场景的环境裁幅')
    let observed = []
    const request = ['为单独补拍的落幅镜头提取环境材质，照片会作为生成模型的直接参考。',
      '只保留补拍稿明确需要的背景局部。把属于旧地点、与目的地不相容的地标、人物和道具从裁幅完全裁掉。允许只截远处的地貌、树干、墙面或光线，不强求画面同时有地面和天空。确认新裁幅边缘也不含冲突的物件。',
      '返回 JSON {"crop":[左,上,宽,高],"description":"仅描述新裁幅可见的材质、天气与光线"}。坐标是相对这张输入图的比例。',arrivalBrief].join('\n')
    const detail = readStoryboardJson(await writeDirection(request,[take],{signal,detail:'high',onImageInput:n=>{observed=n}}))
    const part = detail?.crop
    if (!observed.includes(take.label) || !Array.isArray(part) || part.length!==4 || !part.every(Number.isFinite) ||
      part[0]<0 || part[1]<0 || part[2]<=0 || part[3]<=0 || part[2]*part[3]<0.06 ||
      part[0]+part[2]>1.001 || part[1]+part[3]>1.001 || !detail.description?.trim()) throw new Error('未取得补拍地点的有效环境局部')
    crop = [crop[0]+crop[2]*part[0],crop[1]+crop[3]*part[1],crop[2]*part[2],crop[3]*part[3]]
    bytes = await shotStill({filename,ffmpeg,seconds,crop})
    description=detail.description.trim()
  }
  return {bytes,seconds,crop,description:description.slice(0,800)}
}

async function reviewFilmAppearance({shot,video,setView,portraits,directory,ffmpeg,writeDirection,signal}) {
  const scene = shot.scene?.reference_url
  const clean = {verdict:'accept',characters:[],location:null}
  if (!portraits.length && !scene) return clean
  const file = path.join(directory,'media',path.basename(video.output_url))
  const {duration} = await probeMedia(ffmpeg,file)
  if (!duration) return {verdict:'uncertain',note:'无法取样核对人物和地点'}
  const images = [{dataUrl:await shotReviewFrames({filename:file,ffmpeg,detailed:true}),label:'本次成片 · 八帧时间顺序'}]
  for (const f of [0,0.12,0.48,0.82]) {
    const seconds = duration*f
    images.push(imageOf(await shotStill({filename:file,ffmpeg,seconds}),'本次成片 · '+seconds.toFixed(2)+' 秒大图'))
  }
  if (scene) images.push({url:scene,label:'本场已经采用的地点参考，仅比对布景、空间与光线'})
  if (setView) {
    const wide = await shotStill({filename:setView.file,ffmpeg,seconds:setView.seconds})
    images.push(imageOf(wide,'场景参考的未裁切原帧，核对裁幅外地标、道路两侧与相对方位'))
  }
  if (shot.arrival) images.push({url:shot.arrival.url,label:'本镜落幅地点 · 已采用成片中的环境实图'})
  const problems = []
  const unreadable = []
  const source = shot.video_prompt || shot.description
  const batchSize = Math.min(6,12-images.length)
  for (let first=0;first<Math.max(1,portraits.length);first+=batchSize) {
    const group = portraits.slice(first,first+batchSize)
    const refs = group.map(p=>({url:p.url,label:'定装原图 · '+p.name}))
    const inputs = [...images,...refs]
    let seen = []
    const prompt = [
      '你是动画角色总监和场记，只核对实际成片与绑定原图。角色名、发色、衣服、角、翅膀相同只能定位人，不能据此判定同一张脸。先看定装原图的脸，再逐一在成片大图和八帧里找对应人物。',
      '逐人对照眼睛占脸比例、眼形、鼻梁与嘴唇、脸颊和下颌轮廓、年龄感、头身比，以及着色方式。动漫脸被拍成真人妆造、写实演员扮演卡通角色、群像里两个位置复用同一造型、要求出场的人消失，都判 mismatch。表情、光向和观察角度允许变化。后脑或远景按原稿需要的可辨认特征和整体画风判断，近景脸看不清时用 unreadable。原稿仅画外出声或仅拍手脚，按对应可见部分判断。',
      '逐帧统计每位列名角色的实例。参考图多视角仍是同一个人；前景新增一人而背景保留其原身、同一个人同时坐在两把轮椅上，都属于重复角色，判 mismatch。在 observed 写出秒数、位置和数量，并检查随人物复制的道具。当前定装图决定身份，旧文字档案与实图冲突时按实图核对。',
      'unreadable 要区分证据不足与拍摄失败。如果原稿明确需要看清脸部表演，而实际连续取样证明摄影机一直在背后或遮挡使表演没有被拍到，填写 reshoot:true，并用 observed 指明缺失的原稿表演、时间和遮挡，fix 给出能拍清的机位。未要求露脸的背影、短暂遮挡、取样缺失或画质不足以判断身份，不据此要求重拍，reshoot:false。',
      'location.status 评价观众看到的是否是同一地点。核对主地标及其相对布局、路面、地貌、背景与光线。换了场地、主要地标或剧情依赖的道具出现明确矛盾，判 mismatch。空间一致时，背景小物的型号、纹饰或零件差异单列在 location.detail 并判 match；原稿明确要求特定道具细节或镜头以其为主体时逐项核实。特写和反打按实际可见证据判断。动作或台词正确不能抵消换脸或换地点。',
      '地点参考是一个取景范围。有未裁切原帧时核对原帧两侧的布景。以同一位置确实互相矛盾的物体、地貌或天气作为换景证据；裁幅外没有拍到的空间、换角度后才看见的道具允许存在。群像的景别和遮挡可以变化，在连续画面中追踪每个人，区分短暂遮挡与人物被替换、漏演。',
      '比较的是同一布景中的机位，不要求每镜复刻来源镜头的摄影机位置。同一条道路上前移、偏转或改变焦距都会改变前景侧物是否入画。仅因地标未出现而判换景时，须说明两图机位和景深如何确证其应当可见。主地貌、固定建筑或碑列形制、路面和天气均吻合时，把与本镜动作无关的单件陈设出入记入 detail。实际起点、行动轴线或出口相冲突仍判 mismatch。',
      '本镜若明确从一处移向另一处，分开判断起点、越界瞬间和终点。给了落幅地点实图时对照其地貌与角色最终位置；只在原地跑远须指出。若地点不符的原因是模型反复停在起点，而下一镜的地点实图可用于补足终点，在 location 中加 useNextLocation:true。',
      '本轮 location 负责地点和空间矛盾。若实拍中起、落幅位置均正确，快速动作是否完整仅在 detail 写出取样所见，交给带剪点加密帧的表演审片。末帧仍在原地点、人物走入反方向或根本没有抵达时须判 mismatch。',
      '若无对白，前段身份与主要动作均已拍对、可以剪用，且只有终点或落幅确实拍错，可在 location 加 tailPickup:{"start":原片可用入点秒,"cut":可顺接的动作剪出秒,"prompt":"仅需补拍的尾段，写明出镜角色项目名、目的地、动作和落幅"}。剪点以实拍为准。前段也有问题时省略。',
      '返回 JSON {"characters":[{"name":"原名","status":"match|mismatch|unreadable","reference":"原图脸型及画法","observed":"具体秒数的实拍差异或相符特征","reshoot":false,"fix":"需修正时给出拍法"}],"location":{"status":"match|mismatch|unreadable","observed":"两幅图的具体空间证据","fix":"需修正时填写"}}。只评价这批列名的角色。地点没有参考图时 location 填 null。',
      JSON.stringify({角色:group.map(p=>p.name),场景:shot.location,场景实图说明:shot.scene?.description,本镜原稿:source}),
    ].join('\n')
    const result = readStoryboardJson(await writeDirection(prompt,inputs,{signal,detail:'high',maxDimension:1600,onImageInput:labels=>{seen=labels}}))
    if (!inputs.every(i=>seen.includes(i.label))) return {verdict:'uncertain',note:'人物定装或场景实图未完整送达审片模型'}
    const record = (item,name) => {
      if (!item || !['match','mismatch','unreadable'].includes(item.status) || !item.observed?.trim()) throw new Error('人物或场景审片缺少逐项比对结果')
      const coverageFailure = item.status==='unreadable' && item.reshoot===true && typeof item.fix==='string' && item.fix.trim()
      if (item.status==='mismatch' || coverageFailure) problems.push({name,note:item.observed,fix:item.fix || item.reference || item.observed})
      if (item.status==='unreadable' && !coverageFailure) unreadable.push(name+'：'+item.observed)
    }
    for (const person of group) {
      const item = result?.characters?.find(row=>row.name===person.name)
      record(item,person.name)
      clean.characters.push(item)
    }
    if (scene && first===0) { record(result?.location,'场景');clean.location=result.location }
  }
  if (problems.length) return {...clean,verdict:'retake',note:problems.map(p=>p.name+'：'+p.note).join('\n').slice(0,900),revision:problems.map(p=>p.name+'：'+p.fix).join('\n').slice(0,1000)}
  return unreadable.length ? {...clean,verdict:'uncertain',note:unreadable.join('\n').slice(0,900)} : clean
}

module.exports = { selectScenePlate, reviewFilmAppearance }
