// Slot indices are model-local. A simulation assignment must never silently
// change the shader, enable a cloth solver or create additional strands.
export const surfaceRoles = { skin:'身体', hair:'发束', cloth:'衣料' }
export const drapeDefaults = () => ({pin:.14, travel:23, bend:.44, damping:.18, drag:.86, quality:5, follow:[], anchors:[]})

export const layerDefaults = () => ({thickness:1.2,friction:.28})
export const lockDefaults = () => ({strength:.88,gap:1.6,friction:.25})

export function surfaceDefaults(node) {
  const config = {skin:[], hair:[], cloth:[], gap:1.2, reach:18, strands:true, wrinkle:.45, wavelength:24}
  const roles = new Map()
  for (const s of node.characterLook?.slots || []) roles.set(s.slot,s.role)
  for (const s of node.finishes || []) roles.set(s.slot,s.style)
  for (const [slot,role] of roles) {
    const key = role==='fabric' ? 'cloth' : role
    if (Object.hasOwn(surfaceRoles,key)) config[key].push(slot)
  }
  return config
}

export function surfaceSlots(config) {
  return Object.keys(surfaceRoles).flatMap(key=>config[key]).concat(config.drape?.follow || [], config.drape?.anchors || [])
}

export function validSurfaceSlots(s, model) {
  return !s || (surfaceSlots(s).every(i =>
    i<model.materials?.length && model.surfaces?.[i]?.used!==false) &&
    (s.drape?.pinBones ?? []).every(name=>model.joints?.includes(name)))
}

export const hasFibreSource = (config, finishes) => !!finishes?.some(f =>
  f?.style==='hair' && config.hair.includes(f.slot) &&
  Number.isInteger(f.portrait?.curves) && f.portrait.curves>0)

export function validAssignment(config, finishes=[]) {
  const slots=surfaceSlots(config)
  if (new Set(slots).size!==slots.length || slots.length>128 || config.gap>=config.reach) return false
  if (config.handLimit && !(config.skin.length && config.cloth.length)) return false
  if (config.fibreCollision && !config.fibreDynamics) return false
  if (config.fibreDynamics && !hasFibreSource(config,finishes)) return false
  if (config.drape && (!config.cloth.length || finishes?.some(f=>f?.simulate &&
    (config.cloth.includes(f.slot) || config.drape.follow.includes(f.slot) || config.drape.anchors?.includes(f.slot))))) return false
  if (config.skin.length) return !!(config.hair.length || config.cloth.length)
  return !config.hair.length && !!config.cloth.length && (config.wrinkle>0 || !!config.drape)
}
