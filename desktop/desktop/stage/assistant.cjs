const { object3d, blankShot, kinds, upsertKey, frames, textureSlots } = require('./timeline.mjs')
const { availableAssets } = require('./model-library.cjs')
const { randomUUID } = require('node:crypto')
const { createLightRig, adjustLightRig } = require('./lighting.mjs')
const { remapDirection } = require('./direction-schema.mjs')
const { proposeLook, characterReport, characterRevision } = require('./character.mjs')

const { airPresets, validAir } = require('./air.mjs')
const { detailFields, environmentPresets, environmentOptics } = require('./environment-material.mjs')
const { presetFinish } = require('./finish.mjs')
const fields =
  '在三维空间搭景、调光、角色表演、运镜、渲染。shot=镜号，text=修改摘要，edits=[{op:add|change|key|remove|world|cut|lighting|environment|character|resetCharacter,id:对象编号,kind:新增类型,frame:关键帧或切机位的帧号,values:具体变更字段}]。render 可填 frame 或 shot，frame 为预览帧序号。不需要修改时 edits 可空。渲染另可指定 profile、samples、sampling、filmFilter、temporal。'
function contextFor(store, episode, labels, selected, open) {
  const stage = store.get('stage-' + episode.id)
  const assets = availableAssets(store, episode.project_id, stage)
  if (!stage && !open && !assets.length) return
  const layouts = episode.segments.flatMap((seg) => {
    const shot = stage?.shots[seg.id]
    if (!shot) return []
    const full = seg.id === selected?.id
    return [
      {
        shot: labels.get(seg.id),
        frames: frames(seg),
        camera: shot.camera,
        ...(full && seg.video?.stage_render_stats ? { renderStats: seg.video.stage_render_stats } : {}),
        ...(full ? { world: Object.fromEntries([...world].map((key) => [key, shot[key]])) } : {}),
        nodes: shot.nodes.slice(0, full ? 80 : 25).map((node) => {
          const { id, kind, name, p } = node
          if (!full && kind !== 'camera') return { id, kind, name, p }
          const visible = Object.entries(node).filter(
            ([k]) => editable.has(k) && !['keys', 'bones', 'faces', 'ik', 'secondary'].includes(k),
          )
          return {
            id,
            kind,
            ...Object.fromEntries(visible),
            ...(node.secondary && {secondary:{
              version:node.secondary.version, mix:node.secondary.mix, iterations:node.secondary.iterations, selfCollision:node.secondary.selfCollision,
              roots:node.secondary.chains.map(c=>c.bones[0]), colliders:node.secondary.colliders.length,
            }}),
            eyeLight: node.eyeLight,
            bounceLight: node.bounceLight,
            lightRig: node.lightRig && { ...node.lightRig, path: node.lightRig.path?.length },
            characterLook: node.characterLook?.slots.slice(0, 32).map(({ role, locked }) => ({ role, locked })),
            keys: node.keys?.slice(0, 12),
            bones: Object.keys(node.bones || {}).slice(0, 60),
            faces: Object.keys(node.faces || {}).slice(0, 60),
            ik: node.ik?.map(({ keys, ...constraint }) => constraint),
          }
        }),
      },
    ]
  })
  return {
    open: !!open,
    revision: stage?.revision || 0,
    layouts: layouts
      .sort((a, b) => Number(b.shot === labels.get(selected?.id)) - Number(a.shot === labels.get(selected?.id)))
      .slice(0, 15),
    assets: assets.slice(0, 80).map(({ id, type, name, clips, joints, motionOnly, materials, shapes }) => ({
      id,
      type,
      name,
      clips,
      motionOnly,
      materials: materials?.slice(0, 32),
      shapes: shapes?.slice(0, 60),
      joints: joints?.slice(0, 60),
    })),
  }
}
const guidance =
  '双人机位 direction.racks 可用 [{f:0,focus:"primary"},{f:45,focus:"partner"}]，焦点 primary/partner/both，按 30Hz 刻度升序。启用景深需 aperture 大于零。direction.enabled=false 暂停并保留设置。' +
  '站姿可加 direction.plant=true 双脚定点，support 为左脚承重 0～1，默认 0.5，可写入 cues。走动和腿部 IK 不启用。eyes 为视线幅度，torso 为躯干跟随，均 0～1。模型手臂联动 direction.gesture 为 0～1，默认关闭。articulation 为肩指联动强度 0～1，自动细分单节手指。leftCurl、rightCurl 控制左右手收拢，0～1，默认 0.32，可写入 cues。手臂 IK 和手调骨骼优先。' +
  '模型 direction={target:"注视对象编号",head:0.4,blink:true,listen:true,cues:[{f:45,target:"对象编号",mood:"smile",vowel:"a"}]}。按时间升序，每条为完整状态。表情 neutral/smile/surprise/doubt/squint，口型 a/i/u/e/o 或空。摄影机 direction={target:"模型编号",mode:"single",damping:0.5}，仅跟焦用 focus，双人用 pair 并给 partner。面光 direction={target:"模型编号",role:"fill",amount:0.7}，role 可为 key/fill/rim。关闭用 null。' +
  '4080 节点的影视分层可试用 sampling=varianceGpu，标准及以上质量、至少 32 采样。GPU 累积独立样本，保护重复出现的高频纹理，相邻帧只复用通过运动及遮挡检查的方差。' +
  '新建灯组可选 softEyes=true 扩大眼神灯。光学眼近景可选 sampling=eyes，限 guided、非 draft、至少 24 采样。建议上限 96，眼区追加采样，未找到可见角膜时按全图上限渲染。' +
  '材质槽电影皮肤使用 style=skin、weight=.28、portrait={scatter:1.65,pores:.18,warmth:.25,specular:.36,zones:.68}，散射尺度单位毫米，zones 调曲率分区，complexion 调肤色细节。电影发束使用 style=hair、weight=.76、portrait={flow:90,strands:.38,second:.085,shift:7}，方向和次高光偏移单位度。pigment 压低深发色的手绘亮纹，rounding 控制发束细分圆润度，和 complexion 均为 0–1，默认关闭。同一组的头饰模型可加 hairGuard:true 限制独立发丝外扩。头饰原点在头部中心时可给独立发丝加 fit:4，压发上限为发束跨度的 4%。有 UV0 的发片近景可在 portrait 中加 curves:7800、lift:1.05、taper:.8、sway:.55 生成独立发丝。curves 为根数上限，lift 为蓬松度百分比，taper 调发梢渐隐，sway 调动态惯性，后两项范围 0–1。保留已有粗糙度与法线贴图。' +
  '影视分层的 sampling=variance 为实验性分区补算，非 draft 且至少 32 采样。两批独立初采估计亮度和反射方差，按剩余预算补算。适合对照检查局部反射，留意纹理损失和多次渲染开销。' +
  '复杂遮挡、暗部反弹光可选 sampling=indirect，限 guided 或 transport、非 draft、至少 16 采样。检查 lightSamplingStats 中的暗部和间接光区域平均采样、全图达到上限的比例。' +
  '分区布光用 change 在组或模型、基础几何上设 lightZone 为 subject、prop、foreground、background 或 neutral（取消继承）。world 的 lightMix 用 {preset:"cinema"}，可选 neutral、night、soft，或 {enabled:true,background:[-1,-0.5]} 指定各区直射与反射 EV，各限 ±4，未填区保持原光。仅全场面光参与，bypassZones 可豁免单灯。面光 zoneOverride 如 {background:[-2,-1]} 仅替换此灯在指定区的直射和反射 EV。' +
  '移动承托面用 support.anchor 和 support.pin 分别指定主体和承托面的局部 XYZ 米坐标，按承托面局部 Y 轴查询实际接触高度。普通面光用 hideTransmission 隐藏玻璃后灯面，reflectionGain 设镜面贡献 0 到 1，均独立于漫反射。旧值 indirectOnly 为真时两项均关闭。' +
  '局部空气透视可用 {op:"add",kind:"group",values:{name:"远景雾",p:[0,1,-4],s:[12,4,5],air:{preset:"dusk",clearNear:3,transition:1}}}。预设 soft 柔雾、dusk 雨夜、floor 贴地、window 窗尘。shape 可选 box 或 ellipsoid；heightFade 高度衰减、variation 起伏 0 至 1；frequency 频率 0.1 至 100；seed 种子 0 至 9999。clearNear 和 transition 单位米。' +
  '接触阴影用主体 support={target:"承托面编号",reach:0.08,gap:0,shareLight:true}。target 可为 plane、box、model、terrain。reach 为最大竖直校正米数，gap 为间隙米数，可选局部接触点 anchor。共享受光让主体限定照明也照到承托面。局部体积光在 group 上设 air={distance:18,falloff:0.5,anisotropy:0.3,color:"#cfdeed"}，s 为雾区三轴全长，distance 是中心衰减距离米数。清除用 null。' +
  '环境布光沿用 lighting，preset 可选 window 室内窗光、street 雨夜街景、studio 展品轮廓。绑定布景或道具，默认 scope 为 subject。反射灯单独用 reflectionStops 调整 ±4 EV。调整已有灯组用 {op:"lighting",id:"灯组编号",values:{reflectionStops:-0.5}}，支持 stops、fillStops、reflectionStops 和 span。' +
  '电影灯组用 edits=[{op:"lighting",id:"主体节点编号",frame:0,values:{preset:"soft",side:"auto",offset:[0,0,0],span:1,follow:false}}]。soft 柔光、edge 冷暖逆光、night 夜景人像，side 可选 auto/left/right，offset 是主体局部锚点，span 是受光区域宽度米。stops 调整整组亮度，fillStops 额外调整补光，均为 -4 至 4 EV。已有灯组按单灯 change，面光 spread 1 到 180 度、roundLight 椭圆、lightMode 为 full 照明、reflection 仅反射或 flag 负补光板。scope 选 scene 全场、subject 仅主体、branch 主体所在组。bounce 可加下方柔补。面光 receiver 指定直射对象或组，excludeReceiver:true 时排除它。' +
  '角色材质自动识别用 edits=[{op:"character",id:"模型节点编号"}]，保留待确认槽、手工调整和锁定。恢复用 op:"resetCharacter"。' +
  '轻量 HDR 审片用 filmFilter=guided，关闭运动模糊，视频可选 temporalMode=linear 和 prores=true。保留发光与天空，单次引导降噪，不输出 EXR。' +
  '影视交付可设 filmFilter=transport。灯光采样 lightSampling 默认 tree。大量自发光网格变形时，普通审片及 HDR 均可试用 classic。视频可选 temporalMode=linear、masterLayout=cinema41、prores=true、rate="24"，outputRange 为输出帧区间 [起始帧,结束帧)，从0开始，区间仅存候选。关闭运动模糊及旧时域。离线渲染 filmFilter 默认 default 标准降噪。细线、灯带、霓虹招牌和星空可选 detail 分层降噪，保留直接可见的发光和背景。raw 关闭空间降噪，适用于高采样和后期合成。' +
  '渲染默认 standard。profile 可填 draft、standard、cinema、feature（电影精制），默认各 4、12、64、192 采样。samples 上限 1 至 1024。sampling 默认 profile，预算有限且至少 16 采样时可用 efficient，按像素收敛情况提前结束。uniform 按固定采样数做质量对照。关闭运动模糊的动态整镜可选 sampling=neural，自动启用时域处理，结合自适应采样和前后帧双向光照重建，建议 32 采样起。其余策略可在关闭运动模糊的整镜使用 temporal=true 减少闪烁。重建只应用于视频，EXR 保留原始光照。' +
  '在三维演播厅内拍摄、调整物体或渲染用 stage3d。一个镜头的编辑和渲染合并为一项。右手系，Y 向上，位置 p、旋转 r、缩放 s 和注视点 target 均为三元数组，米、度，30帧/秒，首帧0。相机 lens 焦距毫米、focus 焦点米、aperture 光圈、track 瞄准对象 id、offset 跟踪点、follow 跟随。focusTarget 独立对焦对象 id，focusOffset 为对象局部对焦点。清空 focusTarget 后，manualFocus 为真时使用手动焦点，否则随瞄准点对焦。灯光 power 强度。颜色 color 为十六进制井号加六位。world 调整 sky、ambient、fog、fogHeight（雾层高度米）、skyYaw（环境旋转度）、skyEV（独立背景曝光）、haze、bloom、exposure、blur（运动模糊）、shutter（快门角 1 至 360 度）。烟雾 turbulence 控制湍流频率。对象类型 ' +
  Object.keys(kinds).join('、') +
  '。world 的 indirect、contact、reflections 只影响屏幕空间预览，volume 为体积密度 0 至 1，volumeRange 为体积范围米。地形 terrain 可调 seed、relief、frequency、steps。树林 forest、街区 city 可选静态模型 scatterAsset，count 控制数量，extent 控制范围，height 控制高度。water 用 waves 和 speed。rain、snow 用 count、extent、height、speed、size。' +
  '面光 size 是宽，areaHeight 是高，单位米，省略高度则为正方形。聚光 spotRadius 为半径米，penumbra 为边缘柔化 0 到 1。相机散景 blades 为 0 或 3 到 16，bladeAngle 为正负 180 度内，bokehRatio 为 0.25 到 4。' +
  '独立整张 UV0 的虹膜槽可用 {slot:2,style:"optics",iris:{tint:"#e8a5a0",pupil:0.235,lift:0.56,curve:0.72,fibres:0.49},optics:{coat:0.6,coatRough:0.105,roughness:0.54,metallic:0,ior:1.35}}。pupil 取 0.1 至 0.6，其他强度 0 至 1。独立眼部高光贴片可用 {slot:8,style:"optics",glint:0.16} 控制可见度。槽号按实际资产填写，脸部图集和混合槽不要套用。' +
  '环境预设用 {op:"environment",id:"物体编号",values:{slot:0,preset:"pavement",detail:{wetness:0.6}}}。原材质模型必填 slot，单色实体省略。仅调细节时省略 preset。' +
  Object.entries(environmentPresets).map(([key,[label]]) => key + ' ' + label).join('、') + '。' +
  '环境物体或模型光学槽可在 optics 内设置 grain 微表面、dust 积灰、wetness 湿痕、edgeWear 边缘磨损，均为 0 至 1，默认关闭。detailScale 纹理倍率 0.05 至 50，detailSeed 种子 0 至 9999。保留已有贴图，不覆盖角色。' +
  '实体表面或覆盖材质可加 optics 对象，原模型按槽用 finishes=[{slot:下标,style:optics,optics:参数对象}]。optics 只填要覆盖的项，coat 清漆、coatRough 漆面粗糙度、anisotropy 各向异性、transmission 透射均为 0 到 1，anisoAngle 为拉丝角度，ior 内部折射率、outsideIOR 外部折射率均为 1 到 2.5，absorptionColor 为十六进制透光色，absorptionDistance 为对应路径长度米，0 关闭吸收。玻璃用透射并保持不透明度 1。' +
  '离线 surfacePhysics={skin:[身体槽号],hair:[发束槽号],cloth:[衣料槽号],gap:1.2,reach:18,strands:true,wrinkle:0.45,wavelength:24} 按材质槽分区，三个列表不重叠，距离单位毫米。strands 仅作用于已有独立发丝。handLimit 是离线手臂避让角度上限 0..20°，默认 0，跳过已有手臂 IK。' +
  'surfacePhysics 可加 fibreDynamics:0..1 驱动已生成的曲线发丝，惯性大于零时可加 fibreCollision:true 开启独立发丝互撞。drape:{pin:.14,travel:23,bend:.44,damping:.18,drag:.86,quality:5,follow:[]} 对衣料逐顶点解算。travel 单位毫米，follow 填跟随装饰槽，anchors 填束腰等固定衬层槽，pinBones 填模型骨骼名数组，按蒙皮权重固定贴身衣料及饰边。各槽互斥，不能与已有 simulate 槽重复。' +
  '场景风 windField={velocity:[x,y,z],gust:0..1,frequency:Hz,phase:秒}。已有角色物理可局部改 secondary={version:2,mix:0..1,iterations:1..12,selfCollision:true}，版本 3 跟随原动作（已有发束或衣摆关键帧时优先）、2 惯性、1 经典，切换版本重置物理起始状态。' +
  'drape.selfCollision={thickness:1.2,friction:0.28} 开启同层与跨层布片避让。已绑 secondary 发束骨链且已指定 skin、hair 槽时，surfacePhysics.lockDynamics={strength:0.88,gap:1.6,friction:0.25} 驱动发束弯曲与互撞，可加 flex 控制发梢回弹、twist 控制发束扭转、layers 控制束内分层回摆，均 0～1，默认 0。距离单位毫米。' +
  '材质贴图用资产编号 map、normal、roughMap、metalMap、occlusionMap、emissionMap、microNormal、heightMap、coatRoughMap、absorptionMap。contactMap 白色表示接触外部介质，黑色表示空气。液体与容器接触面只建一次。scratchMap 白色为刻痕，scratches 控制强度 0 至 1。layers 末项输出底色，每项 {op:noise|marble|checker|ramp|mix|multiply,from:色值,to:色值,scale:整数1至48,seed:整数,amount:0至1}，混合和叠底另填前序节点下标 a 和 b。原模型材质槽 finishes=[{slot:从0计的材质下标,style:skin|hair|cloth|collision,weight:0.5,simulate:false,pin:0.12}]。springs=[{bone:根骨名,length:3,stiffness:0.28,damping:0.22,gravity:4,wind:1}]。drivers=[{bone:骨名,shape:形变名,angle:90,weight:1}]。' +
  '模型 asset 用实际资产编号。motionOnly 资产只用于 actions[].asset。actions=[{clip:动作名,start:起帧,end:止帧,speed:倍速,loop:布尔值}]。key 写入指定 frame，values 只填插值参数。要整体改动已有关键帧轨道时 change 的 values.keys 可替换为完整有序数组，每项含 f 和插值参数。空镜头初始对象为 cam、sun、floor。'
const editable = new Set([
  'name',
  'p',
  'r',
  's',
  'target',
  'lens',
  'sensor',
  'aperture',
  'focus',
  'focusTarget',
  'focusOffset',
  'manualFocus',
  'track',
  'follow',
  'offset',
  'shake',
  'power',
  'angle',
  'spotRadius',
  'penumbra',
  'areaHeight',
  'lightMode',
  'receiver',
  'hideTransmission',
  'lightZone', 'zoneOverride', 'bypassZones', 'reflectionGain',
  'excludeReceiver',
  'support',
  'direction',
  'air',
  'roundLight',
  'spread',
  'blades',
  'bladeAngle',
  'bokehRatio',
  'optics',
  'color',
  'size',
  'metal',
  'rough',
  'opacity',
  'glow',
  'wear',
  'asset',
  'parent',
  ...textureSlots,
  'indirectOnly','normalStrength','microStrength','displacement','subdivision','scratches','rise',
  'skin',
  'repeat',
  'layers',
  'finishes',
  'hairGuard',
  'springs', 'secondary', 'surfacePhysics',
  'drivers',
  'scatterAsset',
  'extent',
  'height',
  'speed',
  'waves',
  'relief',
  'frequency',
  'steps',
  'seed',
  'keys',
  'actions',
  'bones',
  'faces',
  'ik',
  'castId',
  'wind',
  'count',
  'turbulence',
  'physics',
  'hidden',
])
const world = new Set([
  'windField',
  'contact',
  'indirect',
  'reflections',
  'volume',
  'volumeRange',
  'ambient',
  'sky',
  'haze',
  'fog',
  'fogHeight',
  'environment',
  'skyYaw',
  'lightMix', 'skyEV',
  'blur',
  'shutter',
  'bloom',
  'exposure',
  'wear',
])
// Older workspaces carry only the material names. Read the GLB header on
// demand for the requested models, without rewriting the original asset.
async function planForStore(store, pid, stage, target, raw) {
  const assets = availableAssets(store, pid, stage)
  if (Array.isArray(raw.edits) && raw.edits.length <= 300) {
    const models = new Map(stage?.shots[target.id]?.nodes.map(n => [n.id, n.asset]))
    for (const edit of raw.edits) {
      const swap = edit?.op === 'change' && edit.values?.asset
      if (swap || (edit?.op === 'add' && edit.values?.asset)) models.set(edit.id, edit.values.asset)
      if (edit?.op !== 'character' && !swap) continue
      const asset = assets.find(a => a.id === models.get(edit.id) && a.type === 'model')
      if (!asset || asset.character) continue
      const path = require('node:path')
      const name = path.basename(asset.url)
      if (!require('../workspace-archive.cjs').mediaName(name) || asset.url !== '/media/' + name || !name.endsWith('.glb')) continue
      const doc = await require('./glb.cjs').inspect(path.join(store.directory, 'media', name), asset.size)
      asset.character = characterReport(doc)
    }
  }
  return plan(stage, target, raw, assets)
}

function plan(stage, target, raw, assets = []) {
  const shot = structuredClone(stage?.shots[target.id] || blankShot())
  const check = (v, message) => {
    if (!v) throw Object.assign(Error(message), { status: 422 })
  }
  const edits = raw.edits || []
  check(Array.isArray(edits) && edits.length <= 300 && (edits.length || raw.render), '请指定编辑或渲染操作')
  for (const { op, id, kind, frame, values: input = {} } of edits) {
    let values = input
    if (op === 'world' && input.lightMix?.preset !== undefined) {
      const { looks, zoneMix } = require('./light-zones.mjs')
      const { preset, ...overrides } = input.lightMix
      check(Object.hasOwn(looks, preset), '未知布光预设')
      values = { ...input, lightMix: { ...zoneMix(preset), ...overrides } }
    }
    if (input.air?.preset !== undefined && (op === 'add' || op === 'change')) {
      const { preset, ...overrides } = input.air
      check(Object.hasOwn(airPresets, preset), '未知雾区预设')
      const air = { ...airPresets[preset][1], ...overrides }
      check(validAir(air), '局部体积光参数无效')
      values = { ...input, air }
    }
    if (op === 'lighting') {
      const existing = shot.nodes.find(n => n.id === id && n.lightRig)
      if (existing) {
        check(Object.keys(values).every(k => ['stops', 'fillStops', 'reflectionStops', 'span'].includes(k)), '灯组调整参数无效')
        try {
          adjustLightRig(existing, shot.nodes, values)
        } catch (error) {
          check(false, error.message)
        }
        continue
      }
      const tick = frame ?? 0
      check(Number.isInteger(tick) && tick >= 0 && tick < frames(target), '帧号超出镜头范围')
      check(Object.keys(values).every((k) => ['preset', 'side', 'offset', 'span', 'follow', 'stops', 'fillStops', 'reflectionStops', 'scope', 'bounce', 'softEyes'].includes(k)), '灯组参数无效')
      try {
        shot.nodes.push(...createLightRig(shot, id, tick, values))
      } catch (error) {
        check(false, error.message)
      }
      continue
    }
    if (op === 'environment') {
      const node = shot.nodes.find(n => n.id === id)
      const asset = assets.find(a => a.id === node?.asset)
      check(node && !node.locked && !node.characterLook && !node.skin && !asset?.joints?.length, '请选择可编辑的环境物体')
      const { slot, preset, detail = {} } = values
      check(Object.keys(values).every(k => ['slot', 'preset', 'detail'].includes(k)), '环境材质参数无效')
      check(preset === undefined || Object.hasOwn(environmentPresets, preset), '未知环境材质')
      check(detail && typeof detail === 'object' && !Array.isArray(detail) &&
        (preset || Object.keys(detail).length) && Object.entries(detail).every(([key, value]) =>
          Object.hasOwn(detailFields, key) && Number.isFinite(value) &&
          value >= detailFields[key][1] && value <= detailFields[key][2]), '环境细节参数无效')
      if (node.kind === 'model' && !node.color) {
        check(Number.isInteger(slot) && slot >= 0 && asset?.surfaces?.[slot]?.used, '请选择已识别的材质槽')
        const prior = node.finishes?.find(f => f.slot === slot)
        check(!prior || (prior.style === 'optics' && !prior.iris && prior.glint == null), '该槽已有角色或模拟材质')
        const next = preset ? presetFinish(preset, slot, prior, asset.surfaces[slot]) : prior || { slot, style: 'optics' }
        if (!prior) next.replaceMaps = true
        next.optics = { ...next.optics, ...detail }
        node.finishes = [...(node.finishes || []).filter(f => f.slot !== slot), next]
      } else {
        check(slot === undefined && node.color && !['area', 'point', 'sun', 'smoke', 'particles', 'forest', 'city', 'snow', 'rain'].includes(node.kind), '请选择实体表面')
        node.optics = { ...(preset ? environmentOptics(preset, null, node) : node.optics), ...detail }
      }
      continue
    }
    check(
      Object.keys(values).every((k) => (op === 'world' ? world : editable).has(k)),
      '存在不支持的三维属性',
    )
    if (op === 'world') {
      Object.assign(shot, values)
      continue
    }
    if (op === 'add') {
      check(Object.hasOwn(kinds, kind), '未知三维对象类型')
      shot.nodes.push({ ...object3d(kind, id || randomUUID()), ...values })
      continue
    }
    const node = shot.nodes.find((n) => n.id === id)
    check(node && !node.locked, '找不到可编辑对象 ' + id)
    if (op === 'character' || op === 'resetCharacter') {
      check(node.kind === 'model' && !node.color, '请选择保留原材质的模型')
      if (op === 'resetCharacter') delete node.characterLook
      else {
        const asset = assets.find(a => a.id === node.asset)
        check(asset?.character, '请先在材质检查器中识别该模型')
        node.characterLook = proposeLook(asset.character, asset.sha, node.characterLook).look
      }
      continue
    }
    if (op === 'change') {
      if (node.kind === 'model' && values.asset && values.asset !== node.asset) {
        delete node.secondary
        delete node.surfacePhysics
        if (node.characterLook) {
          const next = assets.find(a => a.id === values.asset)
          const previous = assets.find(a => a.id === node.asset)
          check(next?.character, '请先识别新模型的材质')
          const revision = characterRevision(node, previous, next, next.character)
          check(!revision.unmatched.length && !revision.skipped, '材质或动作不匹配，请在检查器中更换模型')
          Object.assign(node, revision.patch)
        }
        for (const rig of shot.nodes)
          if (rig.track === node.id && rig.lightRig?.path) delete rig.lightRig.path
      }
      if (values.secondary && node.secondary) {
        check(Object.keys(values.secondary).every(k=>['version','mix','iterations','selfCollision'].includes(k)), '骨链绑定请在角色物理中编辑')
        values = {...values,secondary:{...node.secondary,...values.secondary}}
        if (values.secondary.version!==node.secondary.version) delete values.secondary.entry
      }
      Object.assign(node, values)
      continue
    }
    if (op === 'remove') {
      shot.nodes = shot.nodes.filter((n) => n !== node)
      for (const n of shot.nodes) {
        if (n.focusTarget === id) delete n.focusTarget
        remapDirection(n, key => key === id ? undefined : key)
        if (n.receiver === id) {
          delete n.receiver
          delete n.excludeReceiver
        }
        if (n.support?.target === id) delete n.support
        if (n.lightRig && n.track === id) {
          delete n.track
          delete n.follow
          delete n.lightRig.path
        }
      }
      continue
    }
    check(Number.isInteger(frame) && frame >= 0 && frame < frames(target), '帧号超出镜头范围')
    if (op === 'key') upsertKey(node, frame, values)
    else if (op === 'cut') {
      shot.cuts = shot.cuts.filter((c) => c.f !== frame)
      shot.cuts.push({ f: frame, id })
    } else check(false, '未知三维操作')
  }
  return {
    shot,
    render: raw.render,
    frame: raw.frame ?? 0,
    profile: raw.profile,
    samples: raw.samples,
    sampling: raw.sampling,
    lightSampling: raw.lightSampling,
    filmFilter: raw.filmFilter,
    sceneVersion: raw.sceneVersion, masterLayout: raw.masterLayout, temporalMode: raw.temporalMode,
    outputRange: raw.outputRange, masterRange: raw.masterRange, indirectClamp: raw.indirectClamp, prores: raw.prores, rate: raw.rate,
    temporal: raw.temporal,
  }
}
module.exports = { fields, contextFor, guidance, plan, planForStore }
