const { object3d, blankShot, kinds, upsertKey, frames, textureSlots } = require('./timeline.mjs')
const { randomUUID } = require('node:crypto')

const fields =
  '在三维空间搭景、调光、角色表演、运镜、渲染。shot=镜号，text=修改摘要，edits=[{op:add|change|key|remove|world|cut,id:对象编号,kind:新增类型,frame:关键帧或切机位的帧号,values:具体变更字段}]。render 可填 frame 或 shot，frame 为预览帧序号。不需要修改时 edits 可空。渲染另可指定 profile、samples、sampling、temporal。'
function contextFor(store, episode, labels, selected, open) {
  const stage = store.get('stage-' + episode.id)
  const assets = store.list('stage-asset', episode.project_id)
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
            ([k]) => editable.has(k) && !['keys', 'bones', 'faces', 'ik'].includes(k),
          )
          return {
            id,
            kind,
            ...Object.fromEntries(visible),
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
  '渲染默认 standard。profile 可填 draft、standard、cinema，默认各 4、12、64 采样。samples 上限 1 至 1024。sampling 默认 profile，预算有限且至少 16 采样时可用 efficient，按像素收敛情况提前结束。uniform 按固定采样数做质量对照。关闭运动模糊的动态整镜可选 sampling=neural，自动启用时域处理，结合自适应采样和前后帧双向光照重建，建议 32 采样起。其余策略可在关闭运动模糊的整镜使用 temporal=true 减少闪烁。重建只应用于视频，EXR 保留原始光照。' +
  '在三维演播厅内拍摄、调整物体或渲染用 stage3d。一个镜头的编辑和渲染合并为一项。右手系，Y 向上，位置 p、旋转 r、缩放 s 和注视点 target 均为三元数组，米、度，30帧/秒，首帧0。相机 lens 焦距毫米、focus 焦点米、aperture 光圈、track 瞄准对象 id、offset 跟踪点、follow 跟随。focusTarget 独立对焦对象 id，focusOffset 为对象局部对焦点。清空 focusTarget 后，manualFocus 为真时使用手动焦点，否则随瞄准点对焦。灯光 power 强度。颜色 color 为十六进制井号加六位。world 调整 sky、ambient、fog、fogHeight（雾层高度米）、skyYaw（环境旋转度）、skyEV（独立背景曝光）、haze、bloom、exposure、blur（运动模糊）、shutter（快门角 1 至 360 度）。烟雾 turbulence 控制湍流频率。对象类型 ' +
  Object.keys(kinds).join('、') +
  '。world 的 indirect、contact、reflections 只影响屏幕空间预览，volume 为体积密度 0 至 1，volumeRange 为体积范围米。地形 terrain 可调 seed、relief、frequency、steps。树林 forest、街区 city 可选静态模型 scatterAsset，count 控制数量，extent 控制范围，height 控制高度。water 用 waves 和 speed。rain、snow 用 count、extent、height、speed、size。' +
  '材质贴图用资产编号 map、normal、roughMap、metalMap、occlusionMap、emissionMap。layers 末项输出底色，每项 {op:noise|marble|checker|ramp|mix|multiply,from:色值,to:色值,scale:整数1至48,seed:整数,amount:0至1}，混合和叠底另填前序节点下标 a 和 b。原模型材质槽 finishes=[{slot:从0计的材质下标,style:skin|hair|cloth|collision,weight:0.5,simulate:false,pin:0.12}]。springs=[{bone:根骨名,length:3,stiffness:0.28,damping:0.22,gravity:4,wind:1}]。drivers=[{bone:骨名,shape:形变名,angle:90,weight:1}]。' +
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
  'skin',
  'repeat',
  'layers',
  'finishes',
  'springs',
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
  'skyEV',
  'blur',
  'shutter',
  'bloom',
  'exposure',
  'wear',
])
function plan(stage, target, raw) {
  const shot = structuredClone(stage?.shots[target.id] || blankShot())
  const check = (v, message) => {
    if (!v) throw Object.assign(Error(message), { status: 422 })
  }
  const edits = raw.edits || []
  check(Array.isArray(edits) && edits.length <= 300 && (edits.length || raw.render), '请指定编辑或渲染操作')
  for (const { op, id, kind, frame, values = {} } of edits) {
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
    if (op === 'change') {
      Object.assign(node, values)
      continue
    }
    if (op === 'remove') {
      shot.nodes = shot.nodes.filter((n) => n !== node)
      for (const n of shot.nodes) if (n.focusTarget === id) delete n.focusTarget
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
    temporal: raw.temporal,
  }
}
module.exports = { fields, contextFor, guidance, plan }
