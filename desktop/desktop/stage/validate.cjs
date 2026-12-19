const { frames, kinds, renderProfiles, textureSlots, opticalControls } = require('./timeline.mjs')
const { anchorNames, lightPresets, lightSubjects, lightTargets, rigScopes } = require('./lighting.mjs')
const { validDirection } = require('./direction-schema.mjs')
const { validSprings, validPhysics, validSurfaceSlots } = require('./physics-schema.mjs')
const { validAir } = require('./air.mjs')
const { operators, opticsFields } = require('./material.mjs')
const { validEye } = require('./iris.mjs')
const { validPortrait } = require('./finish.mjs')
const { validLook } = require('./character.mjs')
const { fieldLimits, generators } = require('./world.mjs')
const { executor } = require('./executors.cjs')
const { views, passes: passTypes, frameCount, usesHdr } = require('./delivery.mjs')

const failure = (message, status = 422) => Object.assign(Error(message), { status })
function check(ok, msg = '三维工程数据无效') {
  if (!ok) throw failure(msg)
}
const idOk = (id) =>
  typeof id === 'string' &&
  id.length > 0 &&
  id.length <= 100 &&
  !Object.hasOwn(Object.prototype, id) &&
  [...id].every((c) => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'.includes(c))
const vec = (v) => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x) && Math.abs(x) <= 1e6)
const color = (v) =>
  typeof v === 'string' &&
  v[0] === '#' &&
  v.length === 7 &&
  [...v.slice(1)].every((c) => '0123456789abcdef'.includes(c.toLowerCase()))
const numeric = ['lens', 'focus', 'power', 'glow', 'aperture', 'metal', 'rough', 'opacity', 'size', 'angle', 'value']
function validOptics(optics) {
  return (
    optics === undefined ||
    (optics &&
      typeof optics === 'object' &&
      !Array.isArray(optics) &&
      Object.entries(optics).every(([key, v]) => {
        if (key === 'absorptionColor') return color(v)
        if (!Object.hasOwn(opticsFields, key)) return false
        const [, min, max] = opticsFields[key]
        return Number.isFinite(v) && v >= min && v <= max
      }))
  )
}
function validateKeys(track) {
  check(!track.keys || (Array.isArray(track.keys) && track.keys.length <= 10000), '关键帧数量超限')
  let prev = -1
  for (const key of track.keys || []) {
    check(Number.isInteger(key.f) && key.f > prev, '请检查关键帧顺序')
    prev = key.f
    for (const [prop, value] of Object.entries(key)) {
      if (prop === 'f' || prop === 'ease') continue
      if (prop === 'curve') {
        check(
          Array.isArray(value) && value.length === 4 && value.every((x) => Number.isFinite(x) && x >= 0 && x <= 1),
          '曲线控制点无效',
        )
        continue
      }
      check(
        ['p', 's', 'r', 'target', 'offset', 'focusOffset'].includes(prop)
          ? vec(value)
          : numeric.includes(prop) && Number.isFinite(value),
        '关键帧数值无效',
      )
    }
  }
}
function checkSettings(
  {
    height, samples, device,
    frame,
    profile = 'standard',
    sampling = 'profile',
    filmFilter = 'default',
    sceneVersion, masterLayout, temporalMode, outputRange, masterRange, prores = false, indirectClamp, lightSampling,
    temporal = sampling === 'neural',
    backend = 'cycles',
    rate = '30',
    view = 'AgX',
    master = false,
    passes = [],
  },
  targets,
) {
  const caps = executor(backend).capabilities
  check(caps.devices.includes(device), caps.requiredGpu ? '当前三维渲染仅使用 RTX 4080' : '渲染设备无效')
  check((caps.sampling || ['profile']).includes(sampling), '采样策略无效')
  check((caps.filmFilters || ['default']).includes(filmFilter), '成像滤镜无效')
  check(sampling !== 'neural' || temporal === true, '神经重建需要启用时域处理')
  check(typeof temporal === 'boolean' && (!temporal || (caps.temporal && frame === undefined)), '时域降噪只适用于视频')
  check(
    Object.hasOwn(caps.rates, rate) &&
      typeof rate === 'string' &&
      Object.hasOwn(views, view) &&
      typeof view === 'string',
    '输出帧率或色彩设置无效',
  )
  check(
    typeof master === 'boolean' &&
      Array.isArray(passes) &&
      new Set(passes).size === passes.length &&
      passes.every((k) => typeof k === 'string' && Object.hasOwn(passTypes, k)),
    '母版通道无效',
  )
  check(frame === undefined || rate === '30', '单帧使用编辑时间轴')
  check(
    [720, 1080, 2160].includes(height) &&
      typeof profile === 'string' &&
      Object.hasOwn(renderProfiles, profile) &&
      Number.isInteger(samples) &&
      samples > 0 &&
      samples <= 1024,
  )
  check(Array.isArray(targets) && targets.length > 0 && targets.length <= 200)
  check(sceneVersion == null || sceneVersion === caps.sceneVersion, '场景版本不兼容')
  const transport = filmFilter === 'transport'
  const hdr = usesHdr(filmFilter)
  check(!['variance', 'varianceGpu'].includes(sampling) || (transport && profile !== 'draft' && samples >= 32),
    '方差分区补算需要影视分层、标准以上质量和至少 32 采样')
  check(sampling !== 'eyes' || (filmFilter === 'guided' && profile !== 'draft' && samples >= 24),
    '眼区精采需要轻量 HDR、标准以上质量和至少 24 采样')
  check(sampling !== 'indirect' || (hdr && profile !== 'draft' && samples >= 16),
    '间接光自适应需要轻量 HDR 或影视分层、标准以上质量和至少 16 采样')
  check(filmFilter !== 'guided' || (!master && !passes.length), '多层 EXR 请选择影视分层')
  check(!hdr || (!temporal && sampling !== 'neural'), 'HDR 请使用线性时域处理')
  check(temporalMode == null || (hdr && caps.temporalModes?.includes(temporalMode) && frame === undefined), '时域模式无效')
  check(masterLayout == null || (master && transport && caps.masterLayouts?.includes(masterLayout)), '母版布局无效')
  check(!transport || !master || masterLayout === 'cinema41', '影视分层需要 41 通道母版')
  check(indirectClamp == null || (hdr && [8,16,32].includes(indirectClamp)), '间接光限幅无效')
  check(lightSampling === undefined || ((hdr || caps.reviewLightSampling) && caps.lightSampling?.includes(lightSampling)), '灯光采样无效')
  check(typeof prores === 'boolean' && (!prores || (hdr && caps.prores && frame === undefined)), 'ProRes 需要轻量 HDR 或影视分层视频')
  if (outputRange !== undefined || masterRange !== undefined) {
    check(targets.length === 1 && frame === undefined && caps.outputRange && !temporal, '请选择一个镜头并关闭旧版时域处理')
    const count = frameCount(targets[0], {rate})
    const interval = (range, lo, hi) => Array.isArray(range) && range.length === 2 && range.every(Number.isInteger)
      && range[0] >= lo && range[0] < range[1] && range[1] <= hi
    check(outputRange === undefined || interval(outputRange, 0, count), '输出帧区间无效')
    check(masterRange === undefined || (transport && master && interval(masterRange, ...(outputRange || [0,count]))), '母版保留区间无效')
  }
  check(device !== 'together' || targets.length > 1, '双机协同需要至少两个镜头')
  if (frame !== undefined)
    check(Number.isInteger(frame) && frame >= 0 && frame < frames(targets[0]) && targets.length === 1)
}
function validate(shot, assets) {
  const asset = (id, type) => check(assets.some(a => a.id === id && a.type === type), '引用的三维素材不存在')
  check(shot && Array.isArray(shot.nodes) && shot.nodes.length <= 3000 && color(shot.sky) && Number.isFinite(shot.ambient))
  check((!shot.haze || color(shot.haze)) && ['fog', 'exposure', 'wear', 'bloom'].every(k => shot[k] == null || Number.isFinite(shot[k])))
  check(validPhysics(shot), '角色物理或风场无效，请检查骨链、碰撞体和衣料')
  check(require('./light-zones.mjs').validZones(shot), '分区布光参数无效')
  for (const [k, min, max] of [
    ['skyYaw', -360, 360],
    ['skyEV', -10, 10],
    ['fogHeight', 0, 20000],
    ['shutter', 1, 360],
    ['indirect', 0, 4],
    ['sunBounce', 0, 4],
    ['probeGI', 0, 4],
    ['probeSpan', 2, 80],
    ['contact', 0, 3],
    ['reflections', 0, 3],
    ['volume', 0, 1],
    ['volumeRange', 0.1, 3000],
  ]) {
    check(shot[k] == null || (Number.isFinite(shot[k]) && shot[k] >= min && shot[k] <= max), '环境参数超出范围')
  }
  check(!shot.cuts || Array.isArray(shot.cuts))
  check(shot.temporalAA == null || typeof shot.temporalAA === 'boolean', '时序抗锯齿参数无效')
  check(shot.sunBounces == null || [1, 2, 3].includes(shot.sunBounces), '日光反弹次数无效')
  check(shot.rayBounces == null || [0, 1, 2, 3, 4].includes(shot.rayBounces), '光追反弹次数无效')
  if (shot.environment) asset(shot.environment, 'environment')
  const byId = new Map(shot.nodes.map((n) => [n.id, n]))
  const supports = new Set(shot.nodes.filter(n => n.support).map(n => n.support.target))
  check(byId.size === shot.nodes.length, '对象编号重复')
  for (const n of shot.nodes) check(validDirection(n, byId), '表演、摄影或灯光目标无效')
  check(new Set(shot.nodes.map((n) => n.receiver).filter(Boolean)).size <= 63, '独立受光组过多')
  if (shot.mirror) check(['plane', 'water'].includes(byId.get(shot.mirror)?.kind), '请选择反射平面')
  for (const n of shot.nodes) {
    check(
      idOk(n.id) &&
        Object.hasOwn(kinds, n.kind) &&
        typeof n.name === 'string' &&
        vec(n.p) &&
        vec(n.s) &&
        n.s.every((x) => x > 0) &&
        vec(n.r),
      '请检查对象和变换',
    )
    check((!n.target || vec(n.target)) && (!n.color || color(n.color)) && (!n.wind || vec(n.wind)))
    check(!n.track || (byId.has(n.track) && n.track !== n.id), '跟踪对象已删除')
    if (n.excludeReceiver != null || n.eyeLight != null || n.bounceLight != null || n.fillLight != null)
      check(n.kind === 'area' && [n.excludeReceiver, n.eyeLight, n.bounceLight, n.fillLight].every(
        value => value == null || typeof value === 'boolean') && (!n.excludeReceiver || n.receiver), '灯光范围无效')
    if (n.receiver) {
      const receiver = byId.get(n.receiver)
      check(n.kind === 'area' && receiver && !receiver.lightRig &&
        lightTargets.includes(receiver.kind), '面光受光对象无效')
    }
    if (n.hideTransmission != null || n.reflectionGain != null)
      check(n.kind === 'area' && (n.hideTransmission == null || typeof n.hideTransmission === 'boolean') &&
        (n.reflectionGain == null || (Number.isFinite(n.reflectionGain) && n.reflectionGain >= 0 && n.reflectionGain <= 1)),
      '面光反射或透射参数无效')
    if (n.support != null) {
      const { target, reach, gap = 0, shareLight, anchor, pin } = n.support
      check(lightSubjects.includes(n.kind) && !n.lightRig && !supports.has(n.id) &&
        ['plane', 'box', 'model', 'terrain'].includes(byId.get(target)?.kind), '接触面无效')
      check(Number.isFinite(reach) && reach >= 0.001 && reach <= 10 &&
        Number.isFinite(gap) && gap >= 0 && gap < reach &&
        (anchor === undefined || vec(anchor)) && (pin === undefined || (vec(anchor) && vec(pin))) &&
        (shareLight === undefined || typeof shareLight === 'boolean'),
      '接触范围或锚点无效')
    }
    if (n.air != null) check(n.kind === 'group' && !n.lightRig && color(n.air.color) &&
      validAir(n.air), '局部体积光参数无效')
    if (n.lightRig !== undefined) {
      const rig = n.lightRig
      const target = byId.get(n.track)
      check(n.kind === 'group' && rig && Object.hasOwn(lightPresets, rig.preset) &&
        (rig.scope == null || Object.hasOwn(rigScopes, rig.scope)) &&
        Object.hasOwn(anchorNames, rig.source) && vec(rig.origin) && vec(n.offset) &&
        (rig.path === undefined || (Array.isArray(rig.path) && rig.path.length > 0 && rig.path.length <= 10000 && rig.path.every(vec))) &&
        Number.isFinite(rig.span) && rig.span >= 0.01 && rig.span <= 20 &&
        (!n.track || (lightTargets.includes(target.kind) && !target.lightRig)) &&
        (n.follow == null || typeof n.follow === 'boolean'), '灯组锚点无效')
    }
    if (n.lightMode !== undefined || n.roundLight !== undefined || n.spread !== undefined)
      check(n.kind === 'area' && Number.isFinite(n.size) && n.size > 0 &&
        (n.lightMode === undefined || ['full', 'reflection', 'flag'].includes(n.lightMode)) &&
        (n.roundLight === undefined || typeof n.roundLight === 'boolean'), '面光模式无效')
    check(
      !n.focusTarget || (n.kind === 'camera' && byId.has(n.focusTarget) && n.focusTarget !== n.id),
      '对焦对象已删除',
    )
    check(n.manualFocus == null || typeof n.manualFocus === 'boolean')
    check(n.focusOffset == null || vec(n.focusOffset))
    for (const key of numeric) if (n[key] != null) check(Number.isFinite(n[key]))
    for (const [key, [label, min, max]] of Object.entries(opticalControls[n.kind] || {})) {
      if (n[key] !== undefined) check(Number.isFinite(n[key]) && n[key] >= min && n[key] <= max, label + '超出范围')
    }
    if (n.kind === 'camera' && n.blades !== undefined)
      check(n.blades === 0 || (Number.isInteger(n.blades) && n.blades >= 3 && n.blades <= 16), '光圈叶片数无效')
    check(validOptics(n.optics), '光学材质参数无效')
    if (n.kind === 'model') {
      const model = assets.find(a => a.id === n.asset && a.type === 'model')
      check(model && !model.motionOnly, '找不到角色模型或仅包含动作')
      if (n.characterLook != null) check(validLook(n.characterLook, model), '角色材质版本或源模型不匹配，请重新识别')
      check(validSurfaceSlots(n.surfacePhysics, model), '表面物理引用了无效材质槽或骨骼')
    }
    if (n.scatterAsset) {
      const model = assets.find((a) => a.id === n.scatterAsset && a.type === 'model')
      check(
        ['forest', 'city'].includes(n.kind) && model?.meshes > 0 && !model.joints?.length && !model.clips?.length,
        '请选择静态模型',
      )
    }
    if (['sun', 'area', 'point', 'spot'].includes(n.kind))
      check(color(n.color) && Number.isFinite(n.power) && vec(n.target))
    if (!['model', 'camera', 'group'].includes(n.kind)) check(color(n.color))
    if (Object.hasOwn(generators, n.kind) && !(n.kind === 'terrain' && n.relief == null)) {
      for (const [key, [label, min, max, step]] of Object.entries(fieldLimits)) {
        if (!Object.hasOwn(generators[n.kind], key)) continue
        check(
          Number.isFinite(n[key]) && n[key] >= min && n[key] <= max && (step !== 1 || Number.isInteger(n[key])),
          label + '超出范围',
        )
      }
      if (['city', 'forest', 'rain', 'snow'].includes(n.kind)) {
        check(
          Number.isInteger(n.count) &&
            n.count > 0 &&
            n.count <= (n.kind === 'city' ? 1024 : n.kind === 'forest' ? 3000 : 20000),
          '数量超出范围',
        )
      }
      if (['rain', 'snow'].includes(n.kind)) check(n.size > 0 && Number.isFinite(n.size))
    }
    if (n.kind === 'particles') check(Number.isInteger(n.count) && n.count > 0 && n.count <= 20000)
    if (n.kind === 'smoke')
      check(n.turbulence == null || (Number.isFinite(n.turbulence) && n.turbulence >= 0 && n.turbulence <= 100))
    const range = (v, a, b) => Number.isFinite(v) && v >= a && v <= b
    if (n.indirectOnly != null) check(typeof n.indirectOnly === 'boolean')
    if (n.rise != null) check(n.kind === 'smoke' && range(n.rise, 0, 100), '上升速度无效')
    if (n.hairGuard != null) check(n.kind === 'model' && typeof n.hairGuard === 'boolean', '发丝避让设置无效')
    check(!n.finishes || Array.isArray(n.finishes))
    for(const source of [n,...(n.finishes || [])]) {
      check(source && typeof source === 'object')
      if (source.replaceMaps !== undefined) check(typeof source.replaceMaps === 'boolean')
      for (const key of textureSlots) if (source[key]) asset(source[key], 'texture')
      for (const [k,min,max] of [['normalStrength',0,4],['microStrength',0,4],['displacement',0,.1],
        ['subdivision',0,4],['scratches',0,1],['repeat',.01,256]])
        if(source[k] != null) check(range(source[k],min,max), '材质细节参数无效')
      if(source.subdivision != null) check(Number.isInteger(source.subdivision))
    }
    if (n.layers != null) {
      check(Array.isArray(n.layers) && n.layers.length <= 12, '材质节点过多')
      for (const [i, l] of n.layers.entries()) {
        check(
          l &&
            Object.hasOwn(operators, l.op) &&
            color(l.from) &&
            color(l.to) &&
            Number.isInteger(l.scale) &&
            l.scale >= 1 &&
            l.scale <= 48 &&
            Number.isInteger(l.seed) &&
            Number.isFinite(l.amount) &&
            l.amount >= 0 &&
            l.amount <= 1,
          '材质节点无效',
        )
        if (['mix', 'multiply'].includes(l.op))
          check(
            [l.a, l.b].every((k) => Number.isInteger(k) && k >= 0 && k < i),
            '材质连接无效',
          )
      }
    }
    check(n.skin == null || (Number.isFinite(n.skin) && n.skin >= 0 && n.skin <= 1))
    check(!n.offset || vec(n.offset))
    check(n.kind !== 'camera' || Number.isFinite(n.focus))
    if (n.kind === 'model') check(!n.ik || Array.isArray(n.ik))
    check(!n.actions || Array.isArray(n.actions))
    check(
      !n.finishes ||
        (n.kind === 'model' &&
          Array.isArray(n.finishes) &&
          n.finishes.length <= 128 &&
          new Set(n.finishes.map((s) => s.slot)).size === n.finishes.length &&
          n.finishes.every(
            (s) =>
              Number.isInteger(s.slot) &&
              s.slot >= 0 &&
              validOptics(s.optics) && validEye(s) && validPortrait(s) &&
              (s.style === 'optics'
                ? !s.simulate
                : ['skin', 'hair', 'cloth', 'collision'].includes(s.style) &&
                  range(s.weight, 0, 1) &&
                  typeof s.simulate === 'boolean' &&
                  range(s.pin, 0.01, 0.9)),
          )),
      '材质槽参数无效',
    )
    if (n.finishes?.some(f => f.portrait?.curves)) {
      const surfaces = assets.find(a => a.id === n.asset)?.surfaces
      for (const f of n.finishes) {
        if (!f.portrait?.curves || !surfaces) continue
        check(surfaces[f.slot]?.used && surfaces[f.slot].uv, '独立发丝需要带 UV0 的发片')
      }
    }
    check(validSprings(n.springs), '骨链动力参数无效')
    check(
      !n.drivers ||
        (Array.isArray(n.drivers) &&
          n.drivers.length <= 128 &&
          n.drivers.every(
            (d) =>
              typeof d.bone === 'string' &&
              typeof d.shape === 'string' &&
              range(d.angle, 1, 180) &&
              range(d.weight, 0, 1),
          )),
      '形变驱动无效',
    )
    for (const c of n.actions || []) {
      if (c.asset) asset(c.asset, 'model')
      check(
        typeof c.clip === 'string' &&
          Number.isInteger(c.start ?? 0) &&
          (c.start ?? 0) >= 0 &&
          (c.end == null || (Number.isInteger(c.end) && c.end >= (c.start ?? 0))),
        '动作起止帧无效',
      )
    }
    for (const b of Object.values(n.bones || {})) check(vec(b.r) || b.keys?.some((k) => vec(k.r)))
    for (const k of n.ik || []) check(vec(k.p) && typeof k.tip === 'string')
    if (n.kind === 'camera') check(Number.isFinite(n.lens) && n.lens > 0 && (!n.sensor || n.sensor > 0))
    let parent = n,
      depth = 0
    while (parent.parent) {
      parent = byId.get(parent.parent)
      check(parent && ++depth <= 64, '父子层级无效')
      if (n.support || supports.has(n.id)) check(!parent.support, '接触对象和承托面不能嵌套在另一接触对象内')
    }
    for (const track of [n, ...Object.values(n.bones || {}), ...Object.values(n.faces || {}), ...(n.ik || [])])
      validateKeys(track)
  }
  for (const cut of shot.cuts || []) check(Number.isInteger(cut.f) && cut.f >= 0)
  for (const id of [shot.camera, ...(shot.cuts || []).map((c) => c.id)])
    check(byId.get(id)?.kind === 'camera', '请保留拍摄机位')
}
module.exports = { failure, check, idOk, vec, color, validOptics, validateKeys, checkSettings, validate }
