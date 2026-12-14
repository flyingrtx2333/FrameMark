const fs = require('node:fs/promises')
const { createWriteStream } = require('node:fs')
const { pipeline } = require('node:stream/promises')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { mediaName } = require('../workspace-archive.cjs')
const { frames, kinds, subtree, renderProfiles, textureSlots, opticalControls } = require('./timeline.mjs')
const { anchorNames, lightPresets, lightSubjects, rigScopes } = require('./lighting.mjs')
const { validDirection } = require('./direction-schema.mjs')
const { operators, opticsFields } = require('./material.mjs')
const { validEye } = require('./iris.mjs')
const { inspectSurfaces, validPortrait } = require('./finish.mjs')
const { characterReport, proposeLook, validLook } = require('./character.mjs')
const { fieldLimits, generators } = require('./world.mjs')
const { library } = require('./library.cjs')
const { inspect } = require('./glb.cjs')
const { geometryCache } = require('./geometry-cache.cjs')
const { convert } = require('./worker.cjs')
const { executor, capabilities } = require('./executors.cjs')
const masters = require('./masters.cjs')
const { views, passes: passTypes, frameCount, masterCount, estimateBytes, usesHdr } = require('./delivery.mjs')
const { validUpscaleHost } = require('../video-upscale.cjs')

const mime = {
  '.glb': 'model/gltf-binary',
  '.hdr': 'image/vnd.radiance',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}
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
    height,
    samples,
    device,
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
  check(lightSampling === undefined || (hdr && caps.lightSampling?.includes(lightSampling)), '灯光采样无效')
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
  const asset = (id, type) =>
    check(
      assets.some((a) => a.id === id && a.type === type),
      '引用的三维素材不存在',
    )
  check(
    shot && Array.isArray(shot.nodes) && shot.nodes.length <= 3000 && color(shot.sky) && Number.isFinite(shot.ambient),
  )
  check(!shot.haze || color(shot.haze))
  for (const k of ['fog', 'exposure', 'wear', 'bloom']) check(shot[k] == null || Number.isFinite(shot[k]))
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
        (lightSubjects.includes(receiver.kind) || receiver.kind === 'plane'), '面光受光对象无效')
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
    if (n.air != null) {
      const { color: tint, distance, falloff, anisotropy } = n.air
      check(n.kind === 'group' && !n.lightRig && color(tint) &&
        Number.isFinite(distance) && distance >= 0.05 && distance <= 10000 &&
        Number.isFinite(falloff) && falloff >= 0.05 && falloff <= 1 &&
        Number.isFinite(anisotropy) && Math.abs(anisotropy) <= 0.9, '局部体积光参数无效')
    }
    if (n.lightRig !== undefined) {
      const rig = n.lightRig
      const target = byId.get(n.track)
      check(n.kind === 'group' && rig && Object.hasOwn(lightPresets, rig.preset) &&
        (rig.scope == null || Object.hasOwn(rigScopes, rig.scope)) &&
        Object.hasOwn(anchorNames, rig.source) && vec(rig.origin) && vec(n.offset) &&
        (rig.path === undefined || (Array.isArray(rig.path) && rig.path.length > 0 && rig.path.length <= 10000 && rig.path.every(vec))) &&
        Number.isFinite(rig.span) && rig.span >= 0.01 && rig.span <= 20 &&
        (!n.track || (lightSubjects.includes(target.kind) && !target.lightRig)) &&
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
      asset(n.asset, 'model')
      if (n.characterLook != null)
        check(validLook(n.characterLook, assets.find(a => a.id === n.asset)), '角色材质版本或源模型不匹配，请重新识别')
      check(!assets.find((a) => a.id === n.asset)?.motionOnly, '动作素材只能绑定到角色')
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
    check(
      !n.springs ||
        (Array.isArray(n.springs) &&
          n.springs.length <= 32 &&
          n.springs.every(
            (s) =>
              typeof s.bone === 'string' &&
              Number.isInteger(s.length) &&
              range(s.length, 1, 16) &&
              range(s.stiffness, 0.01, 1) &&
              range(s.damping, 0, 1) &&
              range(s.gravity, 0, 30) &&
              range(s.wind, -30, 30),
          )),
      '骨链动力参数无效',
    )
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
function stageService({ store, domain, directory, ffmpeg, saveMedia, nextVideoVersion, host, notify }) {
  const native = require('./native.cjs').nativeRenderer()
  const mediaDir = path.join(directory, 'media')
  const geometry = geometryCache(directory)
  const sharedLibrary = library({ store, domain, mediaDir, check })
  const assets = (pid) => store.list('stage-asset', pid)
  const current = (eid) => store.get('stage-' + eid) || { id: 'stage-' + eid, episode_id: eid, revision: 0, shots: {} }
  let queue = Promise.resolve(),
    closing = false
  const controllers = new Map()
  async function upload(req, url, pid) {
    domain.require(pid, 'project')
    const name = path.basename(url.searchParams.get('name') || '').slice(-200)
    let ext = path.extname(name).toLowerCase()
    check(Object.hasOwn(mime, ext) || ['.fbx', '.obj', '.gltf', '.bvh'].includes(ext), '不支持的三维素材格式')
    const temp = await fs.mkdtemp(path.join(directory, 'stage-upload-'))
    try {
      const hash = createHash('sha256')
      let size = 0,
        src = path.join(temp, 'source' + ext)
      await pipeline(
        req,
        async function* (chunks) {
          for await (const chunk of chunks) {
            size += chunk.length
            check(size <= 1024 ** 3, '三维素材超过 1 GB')
            hash.update(chunk)
            yield chunk
          }
        },
        createWriteStream(src, { mode: 0o600 }),
      )
      check(size > 0, '素材为空')
      const sha = hash.digest('hex')
      const found = assets(pid).find((a) => a.sha === sha)
      if (found) return found
      if (!mime[ext]) {
        if (ext === '.bvh') check(size <= 64 * 1024 ** 2, '动捕文件超过 64 MB')
        if (ext === '.gltf') {
          const doc = JSON.parse(await fs.readFile(src, 'utf8'))
          check(
            [...(doc.buffers || []), ...(doc.images || [])].every((a) => !a.uri || a.uri.startsWith('data:')),
            '请打包关联文件为 GLB 或内嵌 glTF',
          )
        }
        try {
          await convert(temp, 'source' + ext)
        } catch (e) {
          throw failure('模型转换失败，请检查本机 Blender 或改用 GLB。' + e.message.slice(-160))
        }
        ext = '.glb'
        src = path.join(temp, 'model.glb')
        size = (await fs.stat(src)).size
      }
      const type = ext === '.glb' ? 'model' : ext === '.hdr' ? 'environment' : 'texture'
      let meta = {}
      if (type === 'model') {
        try {
          const doc = await inspect(src, size)
          const counts = (doc.meshes || []).flatMap((m) =>
            m.primitives.map((p) => ((p.mode ?? 4) === 4 ? doc.accessors[p.indices ?? p.attributes.POSITION]?.count || 0 : 0)),
          )
          meta = {
            size,
            triangles: Math.floor(counts.reduce((sum, n) => sum + n, 0) / 3),
            streamable: !doc.animations?.length && !doc.skins?.length && counts.some((n) => n >= 360000),
            clips: (doc.animations || []).map((a, i) => a.name || 'animation_' + i),
            joints: doc.skins?.[0]?.joints?.map((i) => doc.nodes[i].name) || [],
            meshes: doc.meshes?.length || 0,
            materials: (doc.materials || []).map((m, i) => m.name || '材质 ' + (i + 1)),
            surfaces: inspectSurfaces(doc),
            character: characterReport(doc),
            shapes: [...new Set((doc.meshes || []).flatMap((m) => m.extras?.targetNames || []))],
            motionOnly: !doc.meshes?.length && !!doc.animations?.length,
          }
        } catch (e) {
          throw failure('无法导入模型。' + e.message)
        }
      }
      const filename = randomUUID() + ext
      await fs.rename(src, path.join(mediaDir, filename))
      if (meta.streamable) void geometry.get(path.join(mediaDir, filename)).catch(() => {})
      return store.transaction(() => {
        const media = store.put('media', { name: filename, url: '/media/' + filename, mime_type: mime[ext], size })
        return store.put(
          'stage-asset',
          {
            name,
            sha,
            project_id: pid,
            url: media.url,
            media_id: media.id,
            type,
            ...meta,
            source: (url.searchParams.get('source') || '').slice(0, 500),
          },
          pid,
        )
      })
    } finally {
      await fs.rm(temp, { recursive: true, force: true })
    }
  }
  function save(episode, data) {
    const eid = episode.id,
      prev = current(eid)
    if (data.revision !== prev.revision) throw failure('演播厅已更新，请重新载入后编辑', 409)
    check(data.shots && typeof data.shots === 'object' && !Array.isArray(data.shots))
    const library = assets(episode.project_id)
    for (const [id, shot] of Object.entries(data.shots)) {
      check(store.kindOf(id) === 'segment' && store.get(id).episode_id === eid, '该镜头已移出剧集')
      validate(shot, library)
    }
    const next = {
      ...prev,
      revision: prev.revision + 1,
      shots: { ...prev.shots, ...data.shots },
      label: String(data.label || '编辑').slice(0, 80),
    }
    return store.transaction(() => {
      const version = store.put(
        'stage-version',
        { episode_id: eid, revision: next.revision, shots: next.shots, label: next.label },
        eid,
      )
      return store.put('stage', { ...next, version: version.id }, eid)
    })
  }
  function sourceItem(eid, key) {
    check(typeof key === 'string' && key.length === 36, '母版编号无效')
    const job = store
      .list('job', eid)
      .find(
        (j) =>
          j.job_type === 'STAGE_RENDER' &&
          !j.payload_json.operation &&
          j.result_json?.items?.some((item) => item.master?.id === key),
      )
    check(job && job.episode_id === eid, '找不到母版任务')
    const item = job.result_json.items.find((item) => item.master?.id === key)
    const target = job.payload_json.targets.find((t) => t.id === item.segment_id)
    check(target && item.master.count === masterCount(target, job.payload_json.settings), '母版镜头不匹配')
    return { job, item, target }
  }
  function previousMasters(eid, segment, snapshot) {
    const matches = []
    for (const job of store.list('job', eid).reverse()) {
      if (job.job_type !== 'STAGE_RENDER' || job.status !== 'DONE' || job.episode_id !== eid ||
          job.payload_json?.operation || job.payload_json?.locks?.[segment]?.shotHash !== snapshot.shotHash) continue
      const master = job.result_json?.items?.find(item => item.segment_id === segment)?.master
      if (master?.layout === 'cinema41' && Number.isInteger(master.first)) matches.push(master)
      if (matches.length === 8) break
    }
    return matches
  }
  function followUp(eid, key, type, data) {
    const { job, item, target } = sourceItem(eid, key)
    check(['repair', 'grade'].includes(type))
    check(
      !store
        .list('job', eid)
        .some((j) => j.payload_json?.operation?.master === key && ['PENDING', 'RUNNING'].includes(j.status)),
      '该母版正在处理',
    )
    const { version, ratio, settings, locks } = job.payload_json
    const operation = { master: key, type }
    if (type === 'grade' && data.layer !== undefined) {
      check(item.master.layout === 'cinema41' && ['ViewLayer','Spatial','Temporal','Composite'].includes(data.layer))
      if (data.refineTransmission !== undefined) {
        check(typeof data.refineTransmission === 'boolean' && data.layer === 'Composite')
        operation.refineTransmission = data.refineTransmission
      }
      check((operation.refineTransmission && data.frame === undefined) ||
        (Number.isInteger(data.frame) && data.frame >= 0 && data.frame < item.master.count))
      Object.assign(operation,{layer:data.layer,frame:data.frame})
    } else if (type === 'grade') {
      check(
        typeof data.object === 'string' && idOk(data.object) && item.master.passes.includes('matte'),
        '请选择遮罩对象',
      )
      check(Number.isFinite(data.ev) && Math.abs(data.ev) <= 6 && color(data.tint), '调色参数无效')
      check(data.frame == null || (Number.isInteger(data.frame) && data.frame >= 0 && data.frame < item.master.count))
      check(data.material == null || (Number.isInteger(data.material) && data.material >= 0))
      Object.assign(operation, {
        object: data.object,
        material: data.material,
        ev: data.ev,
        tint: data.tint,
        frame: data.frame,
      })
    }
    const device = type === 'grade' ? 'auto' : item.device === 'OPTIX' && process.platform !== 'win32' ? 'remote' : 'local'
    return enqueue(
      store.put(
        'job',
        {
          job_type: 'STAGE_RENDER',
          episode_id: eid,
          status: 'PENDING',
          progress: 0,
          message: type === 'repair' ? '等待校验' : '等待合成',
          payload_json: {
            operation,
            version,
            ratio,
            locks: { [target.id]: locks?.[target.id] },
            targets: [target],
            settings: { ...settings, adopt: false, device },
          },
        },
        eid,
      ),
    )
  }
  // Capture an immutable shot version. A late result must never replace an
  // edit, timing change or a newer take selected while it was rendering.
  function enqueue(job) {
    const control = new AbortController()
    controllers.set(job.id, control)
    const eid = job.episode_id
    const update = (patch) => {
      if (closing || controllers.get(job.id) !== control || !store.get(job.id)) return
      store.put('job', { ...store.get(job.id), ...patch }, eid)
    }
    queue = queue.then(async () => {
      const signal = control.signal
      try {
        signal.throwIfAborted()
        const { version, targets, settings, ratio, operation } = job.payload_json
        const renderer = executor(settings.backend)
        const locks = (job.payload_json.locks ??= {})
        const source = operation && sourceItem(eid, operation.master).item
        if (operation)
          check(
            targets.length === 1 && targets[0].id === source.segment_id && ['repair', 'grade'].includes(operation.type),
          )
        const doc = domain.require(version, 'stage-version')
        const episode = domain.require(eid, 'episode')
        check(idOk(job.id) && doc.episode_id === eid)
        checkSettings(settings, targets)
        const library = assets(episode.project_id)
        const files = Object.fromEntries(
          library.map((a) => {
            const name = path.basename(a.url)
            check(
              mediaName(name) && Object.hasOwn(mime, path.extname(name)) && a.url === '/media/' + name && idOk(a.id),
              '三维素材路径无效',
            )
            return [a.id, path.join(mediaDir, name)]
          }),
        )
        const results = [...(job.result_json?.items || [])]
        update({ status: 'RUNNING', message: '加载三维场景', error_message: '' })
        const pending = targets
          .map((target, i) => i)
          .filter((i) => !results.some((r) => r.segment_id === targets[i].id))
        const order = new Map(targets.map((t, i) => [t.id, i]))
        const portions = targets.map((t, i) => (pending.includes(i) ? 0 : 1))
        const parallel = settings.device === 'together'
        const active = new Map()
        let failed
        async function take(i, machine) {
          const target = targets[i]
          signal.throwIfAborted()
          const segment = domain.require(target.id, 'segment')
          const shot = doc.shots[target.id]
          check(segment.episode_id === eid && frames(target) <= 18000)
          validate(shot, library)
          const nodeHost = host()
          const progress = (portion, detail) => {
            portions[i] = Math.max(portions[i], portion)
            active.set(i, i + 1 + ' / ' + targets.length + ' · ' + detail)
            update({
              current_segment_id: target.id,
              progress: Math.max(
                job.progress || 0,
                Math.floor((100 * portions.reduce((a, b) => a + b, 0)) / targets.length),
              ),
              message: [...active.values()].join('　'),
            })
          }
          const context = {
            directory,
            ffmpeg,
            host: validUpscaleHost(nodeHost) ? nodeHost : '',
            shot,
            segment: target,
            files,
            ratio,
            settings: { ...settings, device: machine },
            signal,
            progress,
            token: 'shot-' + job.id + '-' + i,
          }
          let result
          if (operation?.type === 'grade') {
            const { grade } = require('./grade.cjs')
            result = await grade(context, source.master, operation)
          } else {
            let repair
            if (operation?.type === 'repair') {
              progress(0.01, '校验母版')
              const only = await masters.audit(directory, source.master, signal)
              if (!only.length) {
                update({ result_json: { items: [], repaired: 0 } })
                return
              }
              repair = { only, source: source.master }
            }
            const lock = locks[target.id]
            const engineVersion = renderer.resolveVersion?.(lock?.executor?.version, settings, shot) ?? renderer.version
            const snapshot = await masters.freeze(
              shot,
              files,
              target,
              ratio,
              settings,
              version,
              { id: renderer.id, version: engineVersion },
              signal,
            )
            check(!lock || snapshot.fingerprint === lock.fingerprint, '场景、素材或执行端版本已变化，请重新拍摄')
            if (!lock) {
              locks[target.id] = snapshot
              update({ payload_json: job.payload_json })
            }
            const backend = await renderer.preflight(context)
            if (settings.master) {
              const count = repair ? repair.only.length : frameCount(target, settings)
              const estimate = repair ? { ...settings, masterRange: undefined } : settings
              check(backend.available > Math.max(256 * 1024 ** 2, estimateBytes(estimate, ratio, count)), '母版空间不足')
            }
            const previous = !repair && backend.machine && settings.masterLayout === 'cinema41' &&
              !Number.isInteger(settings.frame) ? previousMasters(eid, target.id, snapshot) : []
            result = await renderer.render({ ...context, snapshot, backend, repair, previous })
            if (repair) {
              update({ result_json: { items: [], repaired: repair.only.length } })
              return
            }
          }
          signal.throwIfAborted()
          const { bytes, still, resolution, device, master, duration } = result
          const mezzanine = result.prores && await saveMedia(result.prores, '.mov', 'video/quicktime')
          const media = await saveMedia(bytes, still ? '.png' : '.mp4', still ? 'image/png' : 'video/mp4')
          signal.throwIfAborted()
          store.transaction(() => {
            const live = domain.require(segment.id, 'segment')
            const item = {
              segment_id: segment.id,
              output_url: media.url,
              prores_url: mezzanine?.url,
              device,
              resolution,
              master,
              still,
              stats: result.stats,
            }
            if (!still) {
              const video = store.put(
                'video',
                {
                  episode_id: eid,
                  project_id: episode.project_id,
                  segment_id: segment.id,
                  version_no: nextVideoVersion(segment.id),
                  model_name: operation?.refineTransmission ? '三维演播厅 · 透射降噪'
                    : operation?.type === 'grade' ? '三维演播厅 · 母版调色' : '三维演播厅 · ' + renderer.name,
                  stage_master: master,
                  stage_prores: mezzanine?.url,
                  stage_render_stats: result.stats,
                  stage_grade: operation?.type === 'grade' ? operation : undefined,
                  stage_rate: settings.rate || '30',
                  billing_mode: 'LOCAL',
                  stage_version: version,
                  stage_job_id: job.id,
                  status: 'SUCCEEDED',
                  output_url: media.url,
                  prompt: target.description,
                  duration_seconds: duration,
                  aspect_ratio: ratio,
                  resolution: settings.height + 'p',
                },
                segment.id,
              )
              item.video_id = video.id
              if (
                !operation &&
                settings.adopt &&
                live.current_video_id === target.current_video_id &&
                live.duration_seconds === target.duration_seconds &&
                JSON.stringify(current(eid).shots[segment.id]) === JSON.stringify(shot)
              ) {
                domain.saveSegment(segment.id, { currentVideoId: video.id, status: 'READY' })
                item.adopted = true
              }
            }
            results.push(item)
            results.sort((a, b) => order.get(a.segment_id) - order.get(b.segment_id))
            update({ result_json: { items: results, ...item } })
          })
          portions[i] = 1
          active.delete(i)
        }
        // Each GPU finishes a whole shot before claiming the next. Preserve
        // completed output on failure and wait for both workers before resume.
        async function drain(machine) {
          while (pending.length && !failed && !signal.aborted) {
            const i = pending.shift()
            try {
              await take(i, machine)
            } catch (error) {
              failed ||= error
              active.delete(i)
            }
          }
        }
        await Promise.all((parallel ? ['remote', 'local'] : [settings.device]).map(drain))
        signal.throwIfAborted()
        if (failed) throw failed
        const repaired = store.get(job.id)?.result_json?.repaired
        update({
          status: 'DONE',
          progress: 100,
          message:
            operation?.type === 'repair'
              ? repaired
                ? '已补算 ' + repaired + ' 帧'
                : '母版完整'
              : operation?.type === 'grade'
                ? '合成完成'
                : '渲染完成',
        })
        notify(job.id, 'DONE')
      } catch (e) {
        if (!closing) {
          const offline = e.code === 'STAGE_GPU_UNAVAILABLE'
          const paused = offline || e.code === 'ENOSPC' || /空间不足|No space left|insufficient disk space|disk full/i.test(e.message)
          update({
            status: control.signal.aborted ? 'CANCELLED' : paused ? 'PAUSED' : 'FAILED',
            error_message: e.message,
            message: control.signal.aborted ? '已取消' : offline ? 'RTX 4080 不可用，已暂停' : paused ? '空间不足，已暂停' : '渲染中断',
          })
          if (!control.signal.aborted) notify(job.id, paused ? 'PAUSED' : 'FAILED', e.message)
        }
      } finally {
        if (controllers.get(job.id) === control) controllers.delete(job.id)
      }
    })
    return job
  }
  async function corneaCopy(pid, assetId, options) {
    domain.require(pid, 'project')
    const source = assets(pid).find(a => a.id === assetId && a.type === 'model' && !a.motionOnly)
    check(source, '找不到角色模型')
    const name = path.basename(source.url)
    check(mediaName(name) && source.url === '/media/' + name && name.endsWith('.glb'), '模型地址无效')
    check(source.size <= 256 * 1024 ** 2, '角色模型超过 256 MB')
    const { corneaVariant } = require('./cornea.mjs')
    const bytes = await fs.readFile(path.join(mediaDir, name))
    let variant
    try {
      variant = await corneaVariant(bytes, options)
    } catch (err) {
      throw failure('眼部建模失败 · ' + err.message.slice(0, 100))
    }
    const url = new URL('http://localhost/')
    url.searchParams.set('name', path.parse(source.name).name + ' · 光学眼.glb')
    url.searchParams.set('source', 'cornea:' + source.sha)
    return upload(require('node:stream').Readable.from([variant]), url, pid)
  }
  function route(method, parts, data) {
    const [, , section, id, , action, jobId, op] = parts
    if (section === 'projects' && method === 'POST' && jobId === 'cornea' && !op)
      return corneaCopy(id, action, data)
    if (section === 'projects' && method === 'GET') {
      domain.require(id, 'project')
      if (action && jobId === 'character') {
        const model = assets(id).find(a => a.id === action && a.type === 'model')
        check(model && !model.motionOnly, '找不到角色模型')
        const name = path.basename(model.url)
        check(mediaName(name) && model.url === '/media/' + name && name.endsWith('.glb'), '模型地址无效')
        const file = path.join(mediaDir, name)
        return inspect(file, model.size).then(doc => {
          const report = characterReport(doc)
          return { report, ...proposeLook(report, model.sha) }
        })
      }
      return { items: assets(id) }
    }
    const episode = domain.require(id, 'episode'),
      doc = current(id)
    if (action === 'masters') {
      check(typeof jobId === 'string')
      const { item } = sourceItem(id, jobId)
      if (method === 'GET' && !op)
        return masters.manifest(directory, item.master).then((m) => ({ ...m, proxy: item.output_url }))
      if (method === 'POST') return followUp(id, jobId, op, data)
      throw failure('母版操作不存在', 404)
    }
    if (action === 'backends' && method === 'GET')
      return fs.statfs(directory).then((stat) => ({ items: capabilities(), available: stat.bavail * stat.bsize }))
    if (action === 'library') return sharedLibrary(method, episode.project_id, jobId, data.itemId)
    if (action === 'prefabs' && method === 'POST') {
      if (doc.revision !== data.revision) throw failure('请先保存最新工程', 409)
      const shot = doc.shots[data.segmentId]
      const root = shot?.nodes.find((n) => n.id === data.nodeId)
      check(root, '请选择要保存的对象')
      return store.put(
        'stage-prefab',
        { type: 'prefab', name: root.name, project_id: episode.project_id, nodes: subtree(shot.nodes, root.id) },
        episode.project_id,
      )
    }
    if (action === 'prefabs' && method === 'DELETE') {
      const item = domain.require(jobId, 'stage-prefab')
      check(item.project_id === episode.project_id)
      store.delete(jobId)
      return { deleted: true }
    }
    if (!action && method === 'GET')
      return {
        ...doc,
        backends: capabilities(),
        prefabs: store.list('stage-prefab', episode.project_id),
        assets: assets(episode.project_id),
        jobs: store
          .list('job', id)
          .filter((j) => j.job_type === 'STAGE_RENDER')
          .reverse()
          .filter((j, i) => i < 30 || ['RUNNING', 'PENDING'].includes(j.status)),
      }
    if (!action && method === 'PUT') return save(episode, data)
    if (action === 'history') {
      if (method === 'GET')
        return {
          items: store
            .list('stage-version', id)
            .map(({ id, label, revision, created_at }) => ({ id, label, revision, created_at }))
            .reverse(),
        }
      check(method === 'POST' && jobId)
      const old = domain.require(jobId, 'stage-version')
      check(old.episode_id === id)
      const shots = Object.fromEntries(
        Object.entries(old.shots).filter(
          ([sid]) => store.get(sid)?.episode_id === id && (!data.segmentId || sid === data.segmentId),
        ),
      )
      check(Object.keys(shots).length, '此版本没有对应的镜头')
      return save(episode, { revision: data.revision, shots, label: '恢复 V' + old.revision })
    }
    if (action === 'edits' && method === 'POST') {
      const rendering = ['frame', 'shot'].includes(data.render)
      const profile = data.profile === undefined ? 'standard' : data.profile
      const options = {
        profile,
        samples: data.samples === undefined ? renderProfiles[profile]?.samples : data.samples,
        frame: data.render === 'frame' ? data.frame : undefined,
        sampling: data.sampling,
        lightSampling: data.lightSampling,
        filmFilter: data.filmFilter,
        sceneVersion: data.sceneVersion, masterLayout: data.masterLayout, temporalMode: data.temporalMode,
        master: !!data.masterLayout, outputRange: data.outputRange, masterRange: data.masterRange, indirectClamp: data.indirectClamp, prores: data.prores, rate: data.rate,
        temporal: data.temporal === undefined ? data.sampling === 'neural' : data.temporal,
      }
      if (rendering) {
        check(data.render !== 'frame' || Number.isInteger(data.frame))
        checkSettings({ ...options, height: 1080, device: 'auto' }, [domain.require(data.segmentId, 'segment')])
        check(!(options.temporal || usesHdr(options.filmFilter)) || !data.shot?.blur, '时域降噪需要关闭运动模糊')
      }
      const saved = save(episode, {
        revision: data.revision,
        shots: { [data.segmentId]: data.shot },
        label: '创作助手',
      })
      const job = rendering
        ? route('POST', [...parts.slice(0, 5), 'renders'], {
            revision: saved.revision,
            segmentIds: [data.segmentId],
            ...options,
            adopt: !options.outputRange,
          })
        : null
      return { revision: saved.revision, job }
    }
    if (action === 'renders' && method === 'POST') {
      if (jobId) {
        const job = domain.require(jobId, 'job')
        check(job.episode_id === id && job.job_type === 'STAGE_RENDER')
        if (op === 'cancel') {
          const control = controllers.get(jobId)
          if (control) {
            control.abort()
            if (job.status === 'PENDING') {
              controllers.delete(jobId)
              store.put('job', { ...job, status: 'CANCELLED', message: '已取消' }, id)
            }
          }
          return { cancelled: !!control }
        }
        check(op === 'resume' && !controllers.has(jobId) && ['CANCELLED', 'FAILED', 'PAUSED'].includes(job.status))
        return enqueue(store.put('job', { ...job, status: 'PENDING', message: '等待续渲', error_message:'' }, id))
      }
      if (data.revision !== doc.revision) throw failure('请先保存最新工程', 409)
      const ids = data.segmentIds
      check(Array.isArray(ids) && ids.length > 0 && ids.length <= 200 && new Set(ids).size === ids.length, '请选择镜头')
      const targets = ids.map((sid) => {
        const seg = domain.require(sid, 'segment')
        check(seg.episode_id === id && Object.hasOwn(doc.shots, sid) && frames(seg) <= 18000, '请先搭建所选镜头')
        return {
          id: sid,
          duration_seconds: seg.duration_seconds,
          current_video_id: seg.current_video_id,
          description: seg.description,
        }
      })
      const {
        height = 1080,
        profile = 'standard',
        sampling = 'profile',
        filmFilter = 'default',
        temporal = sampling === 'neural',
        samples = renderProfiles[profile]?.samples,
        device = 'auto',
        frame,
        adopt = false,
      } = data
      const {
        backend = 'cycles',
        master = false,
        rate = '30',
        view = 'AgX',
        passes = ['geometry', 'matte', 'light'],
      } = data
      const settings = {
        backend,
        master,
        rate: frame == null ? rate : '30',
        view,
        passes: master ? passes : [],
        height,
        profile,
        sampling,
        filmFilter,
        sceneVersion: data.sceneVersion ?? executor(backend).capabilities.sceneVersion,
        masterLayout: data.masterLayout ?? (master && filmFilter === 'transport' ? 'cinema41' : undefined),
        temporalMode: data.temporalMode, outputRange: data.outputRange, masterRange: data.masterRange,
        prores: data.prores, indirectClamp: data.indirectClamp,
        lightSampling: data.lightSampling,
        temporal,
        samples,
        device,
        frame,
        adopt,
      }
      checkSettings(settings, targets)
      check(!settings.outputRange || !adopt, '帧区间仅保存为候选')
      if (usesHdr(filmFilter)) {
        check(targets.every(t => !doc.shots[t.id].blur), 'HDR 需关闭运动模糊')
        if (master) settings.passes = [...new Set([...passes,'geometry','motion','light'])]
      }
      if (temporal && master) settings.passes = [...new Set([...passes, 'geometry', 'motion'])]
      const ratio = domain.require(episode.project_id, 'project').aspect_ratio
      check(
        (!temporal && !settings.passes.includes('motion')) || targets.every((t) => !doc.shots[t.id].blur),
        '运动矢量需要关闭镜头运动模糊',
      )
      return enqueue(
        store.put(
          'job',
          {
            job_type: 'STAGE_RENDER',
            episode_id: id,
            status: 'PENDING',
            progress: 0,
            message: '等待渲染',
            payload_json: { version: doc.version, targets, ratio, settings },
          },
          id,
        ),
      )
    }
    throw failure('演播厅操作不存在', 404)
  }
  return {
    upload,
    trace: native.trace,
    route,
    async geometry(pid, id, name, verify) {
      check(store.kindOf(pid) === 'project' && store.kindOf(id) === 'stage-asset')
      const asset = store.get(id)
      check(asset.project_id === pid && asset.type === 'model')
      check(name === 'proxy.glb' || name==='levels.json' || /^\d{1,6}\.(bin|mid)$/.test(name))
      const source = path.basename(asset.url)
      check(mediaName(source) && asset.url === '/media/' + source && source.endsWith('.glb'))
      if (asset.streamable === false) return
      return geometry.get(path.join(mediaDir, source), name, verify)
    },
    async archive(eid, key, res) {
      const { item } = sourceItem(eid, key)
      const master = item.master
      check(master.count > 0 && master.count <= 18000)
      const files = await masters.inventory(directory, master)
      for (const [file, size] of files)
        check(
          await fs.lstat(path.join(mediaDir, file)).then(
            (stat) => stat.isFile() && stat.size === size,
            () => false,
          ),
          '母版缺帧，请先校验修复',
        )
      res.writeHead(200, {
        'Content-Type': 'application/x-tar',
        'Content-Disposition': 'attachment; filename="FrameMark-' + master.id + '.tar"',
      })
      await pipeline(require('tar').c({ cwd: mediaDir, portable: true, noMtime: true }, [...files.keys()]), res)
    },
    resume() {
      // Progress updates continually change updated_at. Restore the active
      // render first, followed by pending submissions (including retries).
      const jobs = store.list('job')
        .filter(j => j.job_type === 'STAGE_RENDER' && ['PENDING', 'RUNNING'].includes(j.status))
        .sort((a, b) => Number(b.status === 'RUNNING') - Number(a.status === 'RUNNING')
          || a.updated_at.localeCompare(b.updated_at))
      for (const [i, job] of jobs.entries()) {
        if (i && job.status === 'RUNNING') {
          enqueue(store.put('job', { ...job, status: 'PENDING', message: '等待续渲' }, job.episode_id))
        } else enqueue(job)
      }
    },
    async close() {
      closing = true
      native.close()
      for (const controller of controllers.values()) controller.abort()
      await Promise.all([queue, geometry.close()])
    },
  }
}
module.exports = { stageService }
