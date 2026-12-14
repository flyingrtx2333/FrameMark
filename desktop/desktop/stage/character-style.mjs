import { presetFinish } from './finish.mjs'
import { activeSlot, readVariant } from './character.mjs'

export const characterStyles = { gmod: 'GMod 风格', cinema: '动漫电影' }

// Keep style selection on each slot so changing the preset preserves locks.
// Slot overrides in the inspector take precedence over these defaults.
export function applyCharacterStyle(slots, style) {
  if (style && !Object.hasOwn(characterStyles, style)) throw Error('未知角色风格')
  for (const s of slots) {
    if (s.locked || !activeSlot(s)) continue
    if (style) s.characterStyle = style
    else delete s.characterStyle
  }
}

// Expand presets to the same explicit rules as the slot editor. Older render
// workers can consume these shots without a new shader or cache version.
export function manualFinishes(node) {
  return (node.finishes ?? []).filter(f => {
    const previous = node.characterLook?.slots[f.slot]
    return !previous?.characterStyle || JSON.stringify(f) !== JSON.stringify(styleFinish(previous))
  })
}

export function stylePatch(node, look) {
  const manual = manualFinishes(node)
  const finishes = [...manual]
  for (const s of look?.slots ?? []) {
    if (!s.characterStyle || manual.some(f => f.slot === s.slot)) continue
    const rule = styleFinish(s)
    if (rule) finishes.push(rule)
  }
  const patch = { characterLook: look }
  if (finishes.length || node.finishes?.length) patch.finishes = finishes
  return patch
}

export function readStyledVariant(text, report, asset, current) {
  const next = readVariant(text, report, asset, current)
  const source = JSON.parse(text)
  for (const s of next.slots) {
    const old = current?.slots[s.slot]
    const style = (old?.locked ? old : source.slots[s.slot]).characterStyle
    if (style !== undefined) {
      if (typeof style !== 'string' || !Object.hasOwn(characterStyles, style)) throw Error('未知角色风格')
      s.characterStyle = style
    }
  }
  return next
}

export function styleFinish(s) {
  const { slot, role, characterStyle } = s
  if (!characterStyle || role === 'keep' || role === 'light') return
  const optics = (roughness, ior, coat = 0) => ({
    slot, style: 'optics',
    optics: { ior, coat, ...(s.mr ? {} : { roughness, metallic: 0 }) },
  })
  if (role === 'glass') return optics(.18, 1.12)
  if (role === 'decal') return optics(.88, 1.02)
  if (role === 'brushed') return presetFinish('brushed', slot, null, s)
  if (characterStyle === 'gmod') {
    if (role === 'eye') return optics(.48, 1.11, .035)
    if (role === 'hair') return optics(.67, 1.16)
    if (role === 'skin') return optics(.82, 1.08)
    if (role === 'fabric') return optics(.89, 1.12)
  }
  if (characterStyle === 'cinema') {
    if (role === 'skin') {
      const rule = presetFinish('filmSkin', slot, null, s)
      Object.assign(rule.portrait, { scatter: 1.3, warmth: .43, complexion: .21, pores: .09, specular: .28 })
      rule.weight = .23
      rule.optics.coat = .075
      return rule
    }
    if (role === 'hair') {
      const rule = presetFinish('filmHair', slot, null, s)
      Object.assign(rule.portrait, { pigment: .42, rounding: .5, second: .055, strands: .45 })
      return rule
    }
    if (role === 'fabric') return presetFinish('fabric', slot, null, s)
    if (role === 'eye') return presetFinish('eye', slot, null, s)
  }
}
