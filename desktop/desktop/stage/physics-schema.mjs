import { validAssignment } from './surface-physics.mjs'
import { readFileSync } from 'node:fs'

const defs=JSON.parse(readFileSync(new URL('../../shared/schemas/shot.v2.schema.json',import.meta.url),'utf8')).$defs

// Only the closed character-physics definitions use this schema subset.
function matches(value, rule) {
  if (rule.$ref) return matches(value,defs[rule.$ref.split('/').at(-1)])
  if (rule.enum) return rule.enum.includes(value)
  if ('const' in rule) return value===rule.const
  switch (rule.type) {
    case 'object': return !!value && typeof value==='object' && !Array.isArray(value) &&
      rule.required.every(k=>Object.hasOwn(value,k)) &&
      Object.keys(value).every(k=>Object.hasOwn(rule.properties,k) && matches(value[k],rule.properties[k]))
    case 'array': return Array.isArray(value) && value.length>=rule.minItems &&
      value.length<=rule.maxItems && value.every(item=>matches(item,rule.items))
    case 'boolean': return typeof value==='boolean'
    case 'string': return typeof value==='string' && value.length>=rule.minLength && value.length<=rule.maxLength
    case 'integer': case 'number': return Number.isFinite(value) && (rule.type==='number' || Number.isInteger(value)) &&
      value>=rule.minimum && value<=rule.maximum
    default: return false
  }
}

export function validSprings(springs) {
  const range = (v,a,b) => Number.isFinite(v) && v>=a && v<=b
  return !springs || (Array.isArray(springs) && springs.length<=32 && springs.every(s=>
    typeof s?.bone==='string' && Number.isInteger(s.length) && range(s.length,1,16) &&
    range(s.stiffness,.01,1) && range(s.damping,0,1) && range(s.gravity,0,30) && range(s.wind,-30,30)))
}

export { validSurfaceSlots } from './surface-physics.mjs'

export function validPhysics(shot) {
  if (shot.windField!==undefined && !matches(shot.windField,defs.windField)) return false
  for (const node of shot.nodes) {
    if (!node) return false
    if (node.finishes!=null && !Array.isArray(node.finishes)) return false
    if (Array.isArray(node.finishes)) for (const f of node.finishes) {
      if (f?.fabric!==undefined && (f.style!=='cloth' || !matches(f.fabric,defs.fabric))) return false
    }
    const surface=node.surfacePhysics
    if (surface!==undefined && (node.kind!=='model' ||
      !matches(surface,defs.surfacePhysics) || !validAssignment(surface,node.finishes))) return false
    const s=node.secondary
    if (surface?.lockDynamics && (!surface.hair.length || !Array.isArray(s?.chains) ||
      !s.chains.some(c=>c?.kind==='hair'))) return false
    if (s===undefined) continue
    if (node.kind!=='model' || node.springs?.length || !matches(s,defs.secondary)) return false
    const names=s.chains.flatMap(c=>c.bones)
    const used=new Set(names)
    if (names.length>192 || names.length!==used.size || s.colliders.some(c=>used.has(c.a)||used.has(c.b))) return false
    if (s.entry && (s.entry.state.length!==6*names.length || s.entry.bones.length!==names.length ||
      names.some((name,i)=>s.entry.bones[i]!==name))) return false
  }
  return true
}
