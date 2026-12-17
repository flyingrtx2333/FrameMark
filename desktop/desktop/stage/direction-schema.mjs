// All times are absolute editor ticks. Missing tracks leave authored animation alone.
export const reactions = { neutral: '自然', smile: '忍笑', surprise: '惊讶', doubt: '疑惑', squint: '眯眼' }
export const vowels = { '': '原口型', a: 'A', i: 'I', u: 'U', e: 'E', o: 'O' }
export const framing = { focus: '仅跟焦', single: '单人', pair: '双人' }
export const focalPlanes = { both: '双人平衡', primary: '主体', partner: '搭档' }
export const directed = (n) => !!n.direction && n.direction.enabled !== false
export const lightRoles = { key: '主光', fill: '补光', rim: '轮廓光' }

const unit = (x) => x == null || (Number.isFinite(x) && x >= 0 && x <= 1)

export function armAvailable(n, chain) {
  return !n.ik?.some(t => chain.includes(t.tip)) && !chain.some(name => n.bones?.[name])
}

export function validPerformance(n) {
  const d = n.direction
  if (d == null) return true
  if (typeof d !== 'object' || Array.isArray(d)) return false
  const weights = (state) => [state.support, state.leftCurl, state.rightCurl]
  const controls = [d.eyes, d.torso, d.gesture, d.articulation, ...weights(d)]
  if (n.kind !== 'model') return [d.cues, d.plant, ...controls].every(x => x == null)
  return controls.every(unit) &&
    (d.plant == null || typeof d.plant === 'boolean') &&
    (d.cues == null || (Array.isArray(d.cues) && d.cues.length <= 2048 &&
      d.cues.every(c => c && typeof c === 'object' && !Array.isArray(c) && weights(c).every(unit))))
}

export function validDirection(n, nodes) {
  const d = n.direction
  if (d == null) return true
  if (!validPerformance(n)) return false
  const choice = (set, key) => typeof key === 'string' && Object.hasOwn(set, key)
  const target = (id) => id !== n.id && nodes.has(id)
  const model = (id) => target(id) && nodes.get(id).kind === 'model'
  const ordered = (list) =>
    list == null ||
    (Array.isArray(list) &&
      list.length <= 2048 &&
      list.every((b, i) => b && Number.isInteger(b.f) && b.f >= 0 && b.f < 100000 && (!i || b.f > list[i - 1].f)))
  if (
    !unit(d.amount) ||
    (d.enabled != null && typeof d.enabled !== 'boolean') ||
    (n.kind !== 'camera' && d.racks != null)
  )
    return false
  if (n.kind === 'camera')
    return (
      model(d.target) &&
      choice(framing, d.mode) &&
      unit(d.damping) &&
      ordered(d.racks) &&
      (!d.racks || d.racks.every((c) => choice(focalPlanes, c.focus))) &&
      (d.partner == null || (model(d.partner) && d.partner !== d.target)) &&
      (d.mode !== 'pair' || !!d.partner)
    )
  if (n.kind === 'area') return model(d.target) && choice(lightRoles, d.role) && n.lightMode !== 'flag'
  if (
    n.kind !== 'model' ||
    !unit(d.head) ||
    ![d.blink, d.listen, d.reverse].every((x) => x == null || typeof x === 'boolean')
  )
    return false
  const beat = (b) =>
    b &&
    (b.target == null || target(b.target)) &&
    (b.mood == null || choice(reactions, b.mood)) &&
    (b.vowel == null || choice(vowels, b.vowel))
  return beat(d) && ordered(d.cues) && (!d.cues || d.cues.every(beat))
}

// A camera must never silently start focusing on a different actor after
// deleting or instancing a subtree. A missing gaze target can simply release.
export function remapDirection(n, lookup) {
  const d = n.direction
  if (!d) return
  if (d.target) d.target = lookup(d.target)
  if (n.kind !== 'model' && !d.target) return void delete n.direction
  if (d.partner) d.partner = lookup(d.partner)
  if (d.mode === 'pair' && !d.partner) d.mode = 'single'
  if (n.kind === 'model') for (const cue of d.cues || []) if (cue.target) cue.target = lookup(cue.target) ?? null
}
