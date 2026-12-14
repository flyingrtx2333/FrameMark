import { inspectSurfaces, presetFinish, spareMaps } from './finish.mjs'
import { isMask } from './character-files.mjs'

export const lookVersion = 1
export const roles = {
  keep: '原材质',
  skin: '皮肤',
  eye: '眼睛',
  hair: '头发',
  fabric: '服装',
  brushed: '金属',
  glass: '透明配件',
  decal: '五官贴片',
  light: '发光饰品',
}
const patterns = {
  light: /\b(led|neon|lamp|bulb|glow|luminous|catchlight|light|highlight)\b|发光|發光|発光|灯|燈|ハイライト|光源/,
  decal:
    /\b(mouth|teeth|lip|lips|tongue|lash|eyelashes|eyelash|eyebrow|brow|facial|lashes)\b|睫|眉|口腔|嘴|舌|牙|まつげ|まゆ/,
  glass: /\b(glass|glasses|lens|lenses|goggles|visor)\b|眼镜|眼鏡|镜片|玻璃|ガラス|メガネ/,
  eye: /\b(eye|eyes|iris|pupil|cornea|sclera|eyeball|irises)\b|瞳|虹彩|眼球|眼睛|白目|黒目|アイリス/,
  brushed:
    /\b(iron|steel|silver|gold|metal|brass|chain|zipper|buckle|necklace|earring|earrings)\b|金属|金屬|拉链|项链|ネックレス|金具/,
  fabric:
    /\b(fabric|cloth|clothes|clothing|cotton|dress|shirt|tshirt|pants|jeans|coat|uniform|skirt|socks|jacket|sleeve|scarf|hoodie|suit|sweater|trousers)\b|衣|服|裙|裤|袜|布料|マフラー|シャツ|スカート|靴下/,
  hair: /\b(hair|hairstyle|ponytail|bangs|fringe|braid|beard)\b|头发|頭髮|发丝|髪|刘海|辫子|ヘアー/,
  skin: /\b(skin|face|head|cheek|arms|legs|hands|neck)\b|皮肤|皮膚|脸|臉|肌|顔|素体/,
}
const normalize = (v) =>
  String(v ?? '')
    .normalize('NFKC')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z\u3000-\u9fff]+/g, ' ')
    .trim()
const labels = (v) => Object.keys(patterns).filter((k) => patterns[k].test(normalize(v)))
const imageOf = (doc, ref) => doc.images?.[doc.textures?.[ref?.index]?.source]?.name || ''
const materialKey = (name) =>
  String(name || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
const protectedLight = (doc, m) =>
  [m.name, imageOf(doc, m.emissiveTexture), imageOf(doc, m.pbrMetallicRoughness?.baseColorTexture)].some((name) =>
    labels(name).includes('light'),
  )
const peak = (m) =>
  Math.max(...(Array.isArray(m.emissiveFactor) ? m.emissiveFactor.slice(0, 3) : [0])) *
  (m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1)
const dark = (m) => {
  const p = m.pbrMetallicRoughness
  return p?.baseColorFactor?.slice(0, 3).every((v) => v < 0.005)
}

export function characterReport(doc) {
  const facts = inspectSurfaces(doc),
    spare = spareMaps(doc)
  const meshes = facts.map(() => new Set())
  for (const mesh of doc.meshes || [])
    for (const p of mesh.primitives) if (mesh.name) meshes[p.material]?.add(mesh.name)
  const rows = (doc.materials || []).map((m, slot) => {
    const p = m.pbrMetallicRoughness || {},
      alpha = m.alphaMode || 'OPAQUE'
    const info = facts[slot],
      name = m.name || '材质 ' + (slot + 1)
    const tex = imageOf(doc, p.baseColorTexture || m.emissiveTexture)
    const normal = imageOf(doc, m.normalTexture)
    const named = labels(m.name),
      painted = labels(tex),
      geometry = labels([...meshes[slot]].join(' '))
    const reasons = [],
      warnings = []
    const evidence = new Set([...named, ...painted, ...geometry])
    if (protectedLight(doc, m)) reasons.push('灯光或发光贴图')
    if (named.length) reasons.push('名称 ' + named.map((k) => roles[k]).join('/'))
    if (painted.length) reasons.push('贴图 ' + tex.slice(0, 80))
    if (geometry.length) reasons.push('网格 ' + geometry.map((k) => roles[k]).join('/'))
    let role = named[0] || painted[0] || geometry[0] || 'keep'
    if (protectedLight(doc, m)) role = 'light'
    const needsColor = isMask(tex) && !p.baseColorTexture
    const high =
      info.used &&
      !needsColor &&
      (named.length === 1 || (painted.length === 1 && geometry.includes(role))) &&
      evidence.size === 1 &&
      role !== 'light' &&
      !m.extensions?.KHR_materials_pbrSpecularGlossiness
    const energy = peak(m)
    if (role === 'eye' && tex) reasons.push('眼部底图 · ' + tex.slice(0, 80))
    if (role === 'eye' && energy > 0 && m.emissiveTexture) reasons.push('眼部贴图自发光')
    if (/(?:\bcatch ?light\b|\beye highlight\b|眼神光|目ハイライト|瞳ハイライト)/.test(normalize(m.name)))
      reasons.push('独立眼部高光材质')
    const transfer = !!m.emissiveTexture && dark(m) && energy > 0
    const sameImage = p.baseColorTexture?.index === m.emissiveTexture?.index
    const reduce = role !== 'light' && energy > 0.1 && (transfer || sameImage || !m.emissiveTexture)
    if (!info.used) warnings.push('未使用')
    if (!info.uv) warnings.push('缺 UV0')
    if (needsColor) warnings.push('只有明暗遮罩，请一并导入底色')
    else if (transfer && p.baseColorTexture) reasons.push('匹配底色 ' + tex.slice(0, 80))
    else if (transfer) warnings.push('底色仅在自发光通道')
    else if (!info.color) warnings.push('无底色贴图')
    if (energy > 0) reasons.push('自发光 ' + energy.toFixed(2))
    if (reduce) warnings.push('疑似烘焙自发光')
    if (m.extensions?.KHR_materials_unlit) warnings.push('无光照材质')
    if (alpha !== 'OPAQUE') reasons.push(alpha === 'MASK' ? '遮罩 ' + (m.alphaCutoff ?? 0.5) : '透明混合')
    if (!info.normal) warnings.push(spare.normal != null ? '可接回内嵌法线' : '无法线贴图')
    else if (/directx|normal[_ .-]?dx|[_ .-]dx[_.-]/i.test(normal)) warnings.push('疑似 DirectX 法线')
    if (!info.mr) warnings.push(spare.orm != null ? '可接回内嵌 ORM' : '无粗糙度/金属度贴图')
    else reasons.push('粗糙度 G · 金属度 B')
    if (evidence.size > 1) warnings.push('用途冲突')
    if (!reasons.length) reasons.push('缺少用途依据')
    const ambient = m.extras?.mmdAmbient
    const iris =
      role === 'eye' &&
      p.baseColorTexture &&
      !energy &&
      Array.isArray(ambient) &&
      ambient.length === 3 &&
      ambient.every(Number.isFinite)
        ? Math.max(0, Math.min(0.32, Math.min(...ambient) * 0.4))
        : 0
    return {
      slot,
      name,
      role,
      high: !!high,
      reasons,
      warnings,
      alpha,
      reduce,
      transfer,
      iris,
      mr: info.mr,
      normal: info.normal,
      used: info.used,
      emission: energy,
      protected: role === 'light',
      key: materialKey(m.name),
    }
  })
  const source = doc.asset?.extras?.mmd
  const strings = (v) => (Array.isArray(v) ? v.filter((item) => typeof item === 'string') : [])
  const mmd = source && { format: source.format, missing: strings(source.missing), losses: strings(source.losses) }
  return { version: lookVersion, rows, mmd }
}

// Persist decisions, never a modified copy of the source mesh. Only unique
// material names can be transferred between revisions with different hashes.
export function proposeLook(report, sha, prior, finishes = []) {
  const unmatched = [],
    slots = []
  const same = prior?.sourceSha === sha
  const count = new Map()
  for (const r of report.rows) count.set(r.key, (count.get(r.key) || 0) + 1)
  const byName = new Map()
  for (const slot of prior?.slots || []) byName.set(slot.key, byName.has(slot.key) ? null : slot)
  const matched = new Map()
  for (const r of report.rows) {
    const old = same ? prior?.slots[r.slot] : r.key && count.get(r.key) === 1 ? byName.get(r.key) : null
    if (old && r.used && (same || !r.protected)) matched.set(old, r.slot)
    const entry = {
      slot: r.slot,
      key: r.key,
      role: r.high ? r.role : 'keep',
      locked: false,
      manual: false,
      emission: r.high && r.reduce,
      flipY: false,
      alpha: 'source',
      mr: r.mr,
      iris: r.iris,
    }
    if (old && (same || old.locked || old.manual)) {
      Object.assign(entry, old, { slot: r.slot, key: r.key, mr: r.mr })
      if (!same && (!r.used || r.protected || (!r.normal && old.flipY))) {
        entry.role = 'keep'
        entry.emission = entry.flipY = false
        entry.alpha = 'source'
        unmatched.push(old.key || '#' + (old.slot + 1))
      }
    }
    slots.push(entry)
  }
  for (const old of prior?.slots || [])
    if (!matched.has(old) && (old.manual || old.locked || old.role !== 'keep'))
      unmatched.push(old.key || '#' + (old.slot + 1))
  const mapped = []
  for (const finish of finishes) {
    const old = prior?.slots[finish.slot]
    if (!matched.has(old)) unmatched.push(old?.key || '#' + (finish.slot + 1))
    else mapped.push({ ...finish, slot: matched.get(old) })
  }
  return {
    look: { version: lookVersion, sourceSha: sha, slots },
    unmatched: [...new Set(unmatched)],
    finishes: mapped,
  }
}

export function validLook(look, asset) {
  if (!look) return look == null
  return (
    !!asset &&
    look.version === lookVersion &&
    look.sourceSha === asset.sha &&
    Array.isArray(look.slots) &&
    look.slots.length === asset.materials?.length &&
    look.slots.every(
      (s, i) =>
        s?.slot === i &&
        typeof s.key === 'string' &&
        (asset.character
          ? asset.character.rows[i]?.key === s.key
          : s.key === materialKey(asset.materials[i]) || (!s.key && asset.materials[i] === '材质 ' + (i + 1))) &&
        (!activeSlot(s) ||
          (!asset.character?.rows[i]?.protected && !labels(asset.materials[i]).includes('light'))) &&
        (s.iris == null || (Number.isFinite(s.iris) && s.iris >= 0 && s.iris <= 0.5)) &&
        typeof s.role === 'string' &&
        Object.hasOwn(roles, s.role) &&
        ['source', 'MASK', 'BLEND', 'OPAQUE'].includes(s.alpha) &&
        ['locked', 'manual', 'emission', 'flipY', 'mr'].every((k) => typeof s[k] === 'boolean'),
    )
  )
}

// A portable variant only carries decisions, never texture paths, rig data
// or material edits from another project. Rebuild metadata from this asset.
export function readVariant(text, report, asset, current) {
  const look = JSON.parse(text)
  if (!look || !validLook(look, { ...asset, character: report })) throw Error('材质版本或源模型不匹配')
  const next = proposeLook(report, asset.sha).look
  for (const slot of next.slots) {
    const row = report.rows[slot.slot]
    const saved = current?.slots[slot.slot]
    const source = saved?.locked ? saved : look.slots[slot.slot]
    if (activeSlot(source) && (!row.used || row.protected)) throw Error('不可修改受保护的材质')
    for (const field of ['role', 'manual', 'locked', 'alpha', 'emission', 'flipY', 'iris'])
      if (source[field] !== undefined) slot[field] = source[field]
  }
  return next
}

// A re-export can reorder slots while retaining the rig. Preserve compatible
// motion tracks and avoid binding a clip to a different skeleton by position.
export function characterRevision(actor, previous, next, report) {
  const { look, unmatched, finishes } = proposeLook(report, next.sha, actor.characterLook, actor.finishes)
  const joints = new Set(next.joints || [])
  const shapes = new Set(next.shapes || [])
  const sameRig = joints.size > 0 && previous?.joints?.length === joints.size &&
    previous.joints.every(name => joints.has(name))
  const patch = {
    asset: next.id, characterLook: look, finishes,
    bones: Object.fromEntries(Object.entries(actor.bones || {}).filter(([name]) => joints.has(name))),
    faces: Object.fromEntries(Object.entries(actor.faces || {}).filter(([name]) => shapes.has(name))),
    ik: (actor.ik || []).filter(t => sameRig && joints.has(t.tip)),
    springs: (actor.springs || []).filter(t => sameRig && joints.has(t.bone)),
    drivers: (actor.drivers || []).filter(t => joints.has(t.bone) && shapes.has(t.shape)),
    actions: (actor.actions || []).filter(t => t.asset ? sameRig : next.clips?.includes(t.clip)),
  }
  const skipped = ['actions', 'bones', 'faces', 'ik', 'springs', 'drivers'].reduce(
    (n, key) => n + Object.keys(actor[key] || {}).length - Object.keys(patch[key]).length, 0)
  return { patch, unmatched, skipped }
}

export const activeSlot = (s) => s.role !== 'keep' && s.role !== 'light'
export function characterFinishes(n) {
  const rules = [...(n.finishes || [])]
  for (const s of n.characterLook?.slots || []) {
    if (!activeSlot(s) || rules.some((f) => f.slot === s.slot)) continue
    if (s.role === 'decal')
      rules.push({ slot: s.slot, style: 'optics', optics: s.mr ? {} : { metallic: 0, roughness: 0.7 } })
    else rules.push(presetFinish(s.role, s.slot, null, s))
  }
  return rules.map((f) =>
    n.characterLook?.slots[f.slot]?.flipY && activeSlot(n.characterLook.slots[f.slot])
      ? { ...f, flipNormalY: true }
      : f,
  )
}

export function patchCharacter(doc, look) {
  for (const s of look.slots) {
    if (!activeSlot(s)) continue
    const m = doc.materials[s.slot]
    if (!m) throw Error('角色材质槽不存在')
    if (protectedLight(doc, m)) continue
    if (s.emission) {
      const p = (m.pbrMetallicRoughness ??= {})
      if (dark(m) && m.emissiveTexture) {
        p.baseColorTexture ??= m.emissiveTexture
        p.baseColorFactor = [1, 1, 1, p.baseColorFactor[3]]
      }
      m.emissiveFactor = [0, 0, 0]
      delete m.emissiveTexture
      delete m.extensions?.KHR_materials_emissive_strength
    }
    delete m.extensions?.KHR_materials_unlit
    if (s.role === 'eye' && s.iris && m.pbrMetallicRoughness?.baseColorTexture && !peak(m)) {
      // Preserve a small, editable fraction of the painted MMD iris ambient.
      m.emissiveTexture = m.pbrMetallicRoughness.baseColorTexture
      m.emissiveFactor = [s.iris, s.iris, s.iris]
    }
    if (s.alpha !== 'source') m.alphaMode = s.alpha
  }
}
