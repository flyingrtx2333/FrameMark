const path = require('node:path')
const { probeMedia, shotReviewFrames, shotCutFrames, shotStill } = require('./film.cjs')
const { readStoryboardJson } = require('./storyboard.cjs')

const imageOf = (bytes,label) => ({label,dataUrl:'data:image/jpeg;base64,'+bytes.toString('base64')})

async function selectScenePlate({filename,ffmpeg,writeDirection,shot,video,signal,arrivalBrief = undefined,sampleRange = undefined}) {
  const {duration} = await probeMedia(ffmpeg,filename)
  if (!duration) throw new Error('无法读取已选场景来源镜头')
  const start = sampleRange?.start ?? 0
  const end = Math.min(sampleRange?.end ?? duration,duration)
  if (!Number.isFinite(start) || !Number.isFinite(end) || start<0 || end-start<0.25) throw new Error('场景参考的取样区间无效')
  const times = [0.02,0.12,0.20,0.26,0.39,0.57,0.75,0.93].map(f => start+(end-start)*f)
  const images = []
  for (const [i,seconds] of times.entries()) {
    signal.throwIfAborted()
    images.push(imageOf(await shotStill({filename,ffmpeg,seconds}),'取样 '+(i+1)+' · '+seconds.toFixed(2)+' 秒'))
  }
  const prompt = ['你是美术指导。从来源视频的实拍取样中，选一张能支持目标镜稿的场景参考。用全部取样核实空间、光线、剧情所需的地标与道具及其相对位置。由目标镜稿判断所需景别和区域；只有镜稿明确跨越地点时才按到达地选图。',
    '优先保留足以辨认空间的画面。裁切只用于去掉与目标镜稿冲突或无关的部分，保留动作依赖的物件、人物与物件的接触关系和必要地标。不要为得到纯背景或局部材质裁掉关键内容；完整画面合适时直接使用完整画面。描述图中可见内容，未出现的物件不能补写成已被参考图证实。',
    arrivalBrief && '目标镜稿：'+arrivalBrief,
    '返回 JSON {"sample":1,"crop":[0,0,1,1],"description":"可见的地标、相对位置、材质、地面、光线天气，用两三句具体描述"}。crop 为归一化左、上、宽、高，完整画面用 [0,0,1,1]。',
    JSON.stringify({location:shot.location,source:video.source_prompt || shot.video_prompt})].join('\n')
  let seen = []
  const result = readStoryboardJson(await writeDirection(prompt,images,{signal,stage:'场景参考定帧',onImageInput:labels=>{seen=labels}}))
  const index = result?.sample-1
  if (!Number.isInteger(index) || !images[index] || !seen.includes(images[index].label) || !result.description?.trim()) throw new Error('未取得可核对的场景定帧')
  const crop = result.crop
  if (!Array.isArray(crop) || crop.length!==4 || !crop.every(Number.isFinite) || crop[0]<0 || crop[1]<0 || crop[2]<=0 || crop[3]<=0
    || crop[2]*crop[3]<0.16 || crop[0]+crop[2]>1.001 || crop[1]+crop[3]>1.001) throw new Error('场景取景范围无效')
  const seconds = times[index]
  const bytes = await shotStill({filename,ffmpeg,seconds,crop})
  const description = result.description.trim()
  return {bytes,seconds,crop,description:description.slice(0,800)}
}

const cameraReview = [
  '另返回 picture 对象，字段为 status、observed、lighting、physics、focus、performance、fix。逐项用一句短中文写取样秒数、画面位置和具体变化。先独立观察本次成片，再对照原稿和旧版。只把图上确实可见的内容作为依据，静帧不能证明连续移焦、流畅度或声音。',
  'lighting 按项目风格对照环境与人物受光，检查主光来向、亮暗比、遮挡落影、接触阴影及反射。切近景用同场物体比曝光。实景中面部持续无来源地亮成棚拍、阴影反向、角色明显浮贴或画法突变，判 mismatch，写出秒数和具体改法。轻微色差和剧情光效另记。physics 核对头发、衣褶及接触受力。',
  '收到切点连拍时，逐格跟踪同一主体。变身、换装前后如有两种实体同时在场，或受力时手和接触物断开、换边，写明可见的帧号和位置并判 mismatch。区分有意叠化和两个独立实体。用场内参照物核对运动方向，取样间隙不推断为连续。',
  'focus：在起幅、关键动作和落幅分别指出最亮、最锐利、占画幅最大的部分，核对注意力是否及时转移。区分裁出画面与清晰度变化。performance：对照视线落点与目标位置、动作前后眉眼嘴角的变化，检查是否照搬定装表情。',
  'observed 写最影响观感的可见证据，有旧版时指出变化。fix 写具体拍法或可用后期。status 取 match、mismatch、unreadable。实拍有明确穿帮、关键情绪或动作不可读、与创作者指定拍法或画风冲突才判 mismatch。轻微层次差异写入 fix。证据不足以判断关键内容用 unreadable。助手自行设计的机位朝向有差异但叙事成立时，记作观察。',
].join('\n')

async function reviewFilmAppearance({shot,video,setView,portraits,directory,ffmpeg,writeDirection,signal,checkPicture=false,baseline,userRequest,style}) {
  const scene = shot.scene?.reference_url
  const clean = {verdict:'accept',characters:[],location:null}
  if (!portraits.length && !scene && !checkPicture) return clean
  const file = path.join(directory,'media',path.basename(video.output_url))
  const {duration,fps} = await probeMedia(ffmpeg,file)
  if (!duration) return {verdict:'uncertain',note:'无法取样核对人物和地点'}
  const previous = checkPicture && shot.reviewPrevious
  const times = previous ? [] : undefined
  const sample = await shotReviewFrames({filename:file,ffmpeg,detailed:true,sampleTimes:times})
  const images = [{dataUrl:sample,label:'本次成片 · 八帧时间顺序'+(times ? '（秒）'+times.join('、') : '')}]
  // Reuse one still slot for the previous shot without shrinking the cast batch.
  if (previous) {
    const filename = path.join(directory,'media',path.basename(previous.url))
    const sampleTimes = []
    const dataUrl = await shotReviewFrames({filename,ffmpeg,sampleTimes}).catch(()=>null)
    if (!dataUrl) return {verdict:'uncertain',note:'无法读取同场前镜 '+previous.number+' 的采用版，未完成接戏核对'}
    images.push({dataUrl,label:`同场前镜 ${previous.number} V${previous.version} · ${sampleTimes.join('、')} 秒 · 出演 ${previous.cast.join('、')}`})
  }
  for (const f of previous ? [0,0.4,0.82] : [0,0.12,0.48,0.82]) {
    const seconds = duration*f
    images.push(imageOf(await shotStill({filename:file,ffmpeg,seconds}),'本次成片 · '+seconds.toFixed(2)+' 秒大图'))
  }
  if (scene) images.push({url:scene,label:'本场已经采用的地点参考，仅比对布景、空间与光线'})
  if (setView) {
    const wide = await shotStill({filename:setView.file,ffmpeg,seconds:setView.seconds})
    images.push(imageOf(wide,'场景参考的未裁切原帧，核对裁幅外地标、道路两侧与相对方位'))
  }
  if (shot.arrival) images.push({url:shot.arrival.url,label:'本镜场景参考 · 来源视频的实际画面'})
  if (checkPicture) {
    // Reserve slots for a baseline, its matching still and at least one identity.
    const reserved = (baseline?.output_url ? (video.edit?.mode==='POST' ? 2 : 1) : 0) + 1
    const limit = Math.max(0,Math.min(2,12-images.length-reserved))
    const detail = await shotCutFrames({filename:file,ffmpeg,fps,duration,limit,lightCut:video.edit?.lightCut}).catch(()=>[])
    images.push(...detail)
  }
  if (checkPicture && baseline?.output_url) {
    const filename=path.join(directory,'media',path.basename(baseline.output_url))
    const old = await shotReviewFrames({filename,ffmpeg,detailed:true}).catch(()=>null)
    if (old) images.push({dataUrl:old,label:'对照旧版 V'+baseline.version_no+' · 仅比较变化，独立于本次成片'})
    if (video.edit?.mode==='POST') {
      // Post and source have identical timing. Keep room for the cast in a 12-image request.
      const available = Math.max(0,12-images.length-Math.max(1,portraits.length))
      for (const f of [0.48,0.12,0.82].slice(0,available)) {
        const seconds=duration*f
        const frame=await shotStill({filename,ffmpeg,seconds}).catch(()=>null)
        if (frame) images.push(imageOf(frame,'后期前原片 · '+seconds.toFixed(2)+' 秒大图'))
      }
    }
  }
  const problems = []
  const unreadable = []
  const source = (checkPicture && video.source_prompt) || shot.video_prompt || shot.description
  const batchSize = Math.min(6,12-images.length)
  if (batchSize<1) return {verdict:'uncertain',note:'审片参考图超出单次上限'}
  for (let first=0;first<Math.max(1,portraits.length);first+=batchSize) {
    const group = portraits.slice(first,first+batchSize)
    const refs = group.map(p=>({url:p.url,label:'定装原图 · '+p.name}))
    const inputs = [...images,...refs]
    let seen = []
    const prompt = [
      '你是摄影指导和场记，核对实际成片与绑定原图。角色名、发色、衣服、角、翅膀相同只能定位人，不能据此判定同一张脸。先看定装原图的脸，再逐一在成片大图和八帧里找对应人物。对照旧版只作比较，不能把旧版的人或问题计入本次成片。',
      '逐人对照眼睛占脸比例、眼形、鼻梁与嘴唇、脸颊和下颌轮廓、年龄感、头身比，以及着色方式。动漫脸被拍成真人妆造、写实演员扮演卡通角色、群像里两个位置复用同一造型、要求出场的人消失，都判 mismatch。表情、光向和观察角度允许变化。后脑或远景按原稿需要的可辨认特征和整体画风判断，近景脸看不清时用 unreadable。原稿仅画外出声或仅拍手脚，按对应可见部分判断。',
      '逐帧统计每位列名角色的实例。参考图多视角仍是同一个人。前景新增一人而背景保留其原身、同一个人同时坐在两把轮椅上，都属于重复角色，判 mismatch。在 observed 写出秒数、位置和数量，并检查随人物复制的道具。',
      '定装图核对身份与画风。以创作者原话、剧情必需的物件和表演为准。拍法补充的妆效、尘土轻重、饰物侧别、发丝、细微眼神和光向差异不影响叙事时，人物和画面都判 match。关键道具错人、消失或明显变形仍判 mismatch。',
      '每个 mismatch 在 observed 写清秒数和可见的重大问题。跨切穿帮要给前后两处证据。剧情冲突引用创作者原话或原稿的关键情节。不要罗列无关细节。',
      'unreadable 要区分证据不足与拍摄失败。如果原稿明确需要看清脸部表演，而实际连续取样证明摄影机一直在背后或遮挡使表演没有被拍到，填写 reshoot:true，并用 observed 指明缺失的原稿表演、时间和遮挡，fix 给出能拍清的机位。未要求露脸的背影、短暂遮挡、取样缺失或画质不足以判断身份，不据此要求重拍，reshoot:false。',
      'location.status 评价观众看到的是否是同一地点。核对主地标及其相对布局、路面、地貌、背景与光线。换了场地、主要地标或剧情依赖的道具出现明确矛盾，判 mismatch。空间一致时，背景小物的型号、纹饰或零件差异单列在 location.detail 并判 match；原稿明确要求特定道具细节或镜头以其为主体时逐项核实。特写和反打按实际可见证据判断。动作或台词正确不能抵消换脸或换地点。',
      '地点参考是一个取景范围。有未裁切原帧时核对原帧两侧的布景。以同一位置确实互相矛盾的物体、地貌或天气作为换景证据；裁幅外没有拍到的空间、换角度后才看见的道具允许存在。群像的景别和遮挡可以变化，在连续画面中追踪每个人，区分短暂遮挡与人物被替换、漏演。',
      '比较的是同一布景中的机位，不要求每镜复刻来源镜头的摄影机位置。同一条道路上前移、偏转或改变焦距都会改变前景侧物是否入画。仅因地标未出现而判换景时，须说明两图机位和景深如何确证其应当可见。主地貌、固定建筑或碑列形制、路面和天气均吻合时，把与本镜动作无关的单件陈设出入记入 detail。实际起点、行动轴线或出口相冲突仍判 mismatch。',
      '本镜若明确从一处移向另一处，分开判断起点、越界瞬间和终点。给了落幅地点实图时对照其地貌与角色最终位置；只在原地跑远须指出。若地点不符的原因是模型反复停在起点，而下一镜的地点实图可用于补足终点，在 location 中加 useNextLocation:true。',
      '本轮 location 负责地点和空间矛盾。若实拍中起、落幅位置均正确，快速动作是否完整仅在 detail 写出取样所见，交给带剪点加密帧的表演审片。末帧仍在原地点、人物走入反方向或根本没有抵达时须判 mismatch。',
      '若无对白，前段身份与主要动作均已拍对、可以剪用，且只有尾段确实拍错，可在 location 加 tailPickup:{"start":原片可用入点秒,"cut":可顺接的动作剪出秒,"prompt":"仅需补拍的尾段，写明出镜角色项目名、地点、道具、动作和落幅"}。同场补拍延续原片空间，跨场按镜稿指定地点。剪点以实拍为准。前段也有问题时省略。',
      '返回 JSON {"characters":[{"name":"原名","status":"match|mismatch|unreadable","reference":"原图脸型及画法","observed":"具体秒数的实拍差异或相符特征","reshoot":false,"fix":"需修正时给出拍法"}],"location":{"status":"match|mismatch|unreadable","observed":"两幅图的具体空间证据","fix":"需修正时填写"}}。只评价这批列名的角色。地点没有参考图时 location 填 null。',
      'characters 只判断身份、人数、画风与剧情造型。机位、朝向、光影或动作的差异归入 picture，不能据此判错人。',
      first===0 && checkPicture ? cameraReview : '',
      previous && first===0 ? [
        '先审接戏。前镜拍法仅供认人，以实拍为准：'+previous.brief,
        '在 characters 之前单独返回 continuity 数组，每个前镜角色一条，尤其本镜未列名的邻座。名单：'+JSON.stringify(previous.cast),
        '格式 [{"name":"原名","status":"match|mismatch|unreadable","observed":"前镜秒数、邻座、手持物 → 本镜秒数、对应位置实况","fix":"修正构图"}]。每项限一句。定装只评价本镜的 characters。',
        '选前镜最清楚的群像及收尾，对照本镜同侧视角拉开后、切反打之前。借桌沿、肩距、椅背追踪两侧应有的衣袖、身体和随身道具。紧邻人物原位露出空座、同桌变成独立工位、关键道具无故换人均判 mismatch。特写裁出、遮挡、反打、剧情离席或转场不算消失。不同秒的同一人不能累计为分身。',
      ].join('\n') : '',
      video.edit?.mode==='POST' && first===0 ? '这是原片的后期候选。对比同秒大图，说明注意力、层次和肤色实际改变了什么，有没有压黑、偏色、失去动作细节。把原有的动作和物理问题与新增的后期问题分开。只依据收到的画面，不把后期要求当作已实现的效果。' : '',
      JSON.stringify({角色:group.map(({name,look,imageStyle,description})=>({name,look,imageStyle,description})),场景:shot.location,场景实图说明:shot.scene?.description,
        本镜原稿:shot.reviewSource || shot.video_prompt || shot.description,本次拍法:source,项目风格:style,创作者要求:userRequest,实际秒数:duration}),
    ].join('\n')
    const result = readStoryboardJson(await writeDirection(prompt,inputs,{signal,stage:'画面与角色审片',task:checkPicture ? 'film' : undefined,detail:'high',maxDimension:1600,onImageInput:labels=>{seen=labels}}))
    if (!inputs.every(i=>seen.includes(i.label))) return {verdict:'uncertain',note:'人物定装或场景实图未完整送达审片模型'}
    const record = (item,name) => {
      if (!item || !['match','mismatch','unreadable'].includes(item.status) || !item.observed?.trim()) throw new Error('人物或场景审片缺少逐项比对结果')
      const coverageFailure = item.status==='unreadable' && item.reshoot===true && typeof item.fix==='string' && item.fix.trim()
      if (item.status==='mismatch' || coverageFailure) problems.push({name,note:item.observed,fix:item.fix || item.reference || item.observed})
      if (item.status==='unreadable' && !coverageFailure) unreadable.push(name+'：'+item.observed)
    }
    if (previous && first===0) {
      clean.continuity = []
      for (const name of previous.cast) {
        const item = Array.isArray(result?.continuity) && result.continuity.find(row=>row?.name===name)
        if (!item || !['match','mismatch','unreadable'].includes(item.status) || typeof item.observed!=='string' || !item.observed.trim()) {
          unreadable.push('前镜接戏未核对：'+name)
        } else {
          clean.continuity.push({name,status:item.status,observed:item.observed.trim().slice(0,240)})
          if (item.status==='mismatch') problems.push({name:'接戏 · '+name,note:item.observed,fix:item.fix || item.observed})
        }
      }
      if (problems.length && result.picture) {
        result.picture.status='mismatch'
        result.picture.observed=problems.map(p=>p.name+'：'+p.note).join('；')+'。'+(result.picture.observed || '')
        result.picture.fix=[...problems.map(p=>p.fix),result.picture.fix].filter(Boolean).join('；')
      }
    }
    for (const person of group) {
      const item = result?.characters?.find(row=>row.name===person.name)
      record(item,person.name)
      clean.characters.push(item)
    }
    if (scene && first===0) { record(result?.location,'场景');clean.location=result.location }
    if (checkPicture && first===0) {
      const fields=['observed','lighting','focus','physics','performance']
      if (fields.every(key=>typeof result?.picture?.[key]==='string' && result.picture[key].trim())) {
        const picture = result.picture
        clean.picture={status:picture.status}
        for (const key of [...fields,'fix']) clean.picture[key]=typeof picture[key]==='string' ? picture[key].trim().slice(0,400) : ''
        if (!clean.continuity?.some(item=>item.status==='mismatch')) record(clean.picture,'画面')
        clean.note=clean.picture.observed
      } else unreadable.push('缺少拍摄效果的实图判断')
    }
  }
  if (problems.length) return {...clean,verdict:'retake',note:problems.map(p=>p.name+'：'+p.note).join('\n').slice(0,900),revision:problems.map(p=>p.name+'：'+p.fix).join('\n').slice(0,1000)}
  return unreadable.length ? {...clean,verdict:'uncertain',note:unreadable.join('\n').slice(0,900)} : clean
}

module.exports = { selectScenePlate, reviewFilmAppearance }
