// @ts-check
/**
 * Lightweight zero-dependency validator for Stage3D baked shot.json (sceneVersion 2).
 * Keeps Node (bake.mjs / service.cjs) and Python (engine.py) aligned on one contract.
 */

import { validPerformance } from '../../desktop/stage/direction-schema.mjs'
import { validPhysics } from '../../desktop/stage/physics-schema.mjs'
import { validZones } from '../../desktop/stage/light-zones.mjs'
import { readFileSync } from 'node:fs'

const contract = JSON.parse(readFileSync(new URL('./shot.v2.schema.json', import.meta.url), 'utf8'))
const schema = contract.oneOf[1]
const airSpec = contract.$defs.localAir
const airNumbers = Object.entries(airSpec.properties).filter(([, r]) => r.type === 'number')
const detailRules = Object.entries(contract.$defs.environmentOptics.properties)
const fields = schema.properties
const VALID_PROFILES = new Set(fields.profile.enum)
const pose = fields.motion.additionalProperties.items
/** @type {[string, number][]} */
const vectors = pose.required.map(/** @param {string} k */ k => [k, pose.properties[k].minItems])
const scalars = Object.keys(pose.properties).filter(k => pose.properties[k].type === 'number')
const EXPECTED_SPACE = Object.fromEntries(fields.space.required.map(/** @param {string} k */ k => [k, fields.space.properties[k].const]))

/** @param {unknown} v */
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
/** @param {unknown} v @param {number} n */
const isVec = (v, n) => Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x))

/**
 * Validate a Stage3D baked shot specification against the shot.v2 contract.
 * @param {any} spec
 * @returns {import('../types/domain.d.ts').ValidationResult}
 */
export function validateShotSpec(spec) {
  const errors = []
  if (!isObj(spec)) return { ok: false, errors: ['spec must be a JSON object'] }

  // Asset conversion mode
  if ('convert' in spec) {
    if (Object.keys(spec).length !== 1) errors.push('unexpected conversion fields')
    if (typeof spec.convert !== 'string' || !spec.convert.trim()) {
      errors.push('convert must be a non-empty string')
    }
    return { ok: errors.length === 0, errors }
  }

  if (spec.sceneVersion !== fields.sceneVersion.const) errors.push(`sceneVersion must be 2 (got ${spec.sceneVersion})`)

  if (!isObj(spec.space)) {
    errors.push('space must be an object')
  } else {
    for (const [key, expected] of Object.entries(EXPECTED_SPACE)) {
      if (spec.space[key] !== expected) {
        errors.push(`space.${key} must be "${expected}" (got ${JSON.stringify(spec.space[key])})`)
      }
    }
  }

  if (!isObj(spec.time)) {
    errors.push('time must be an object')
  } else {
    if (!(typeof spec.time.ticksPerSecond === 'number' && spec.time.ticksPerSecond > 0)) {
      errors.push('time.ticksPerSecond must be a positive number')
    }
    if (typeof spec.time.rate !== 'string' || !spec.time.rate) errors.push('time.rate must be a non-empty string')
    if (!Number.isInteger(spec.time.first) || spec.time.first < 0) errors.push('time.first must be a non-negative integer')
    if (!Number.isInteger(spec.time.last) || spec.time.last < spec.time.first) {
      errors.push('time.last must be an integer >= time.first')
    }
    if (!(typeof spec.time.ticksPerFrame === 'number' && spec.time.ticksPerFrame > 0)) {
      errors.push('time.ticksPerFrame must be a positive number')
    }
  }

  if (!isObj(spec.dependencies)) errors.push('dependencies must be an object')

  if (!isObj(spec.shot) || !Array.isArray(spec.shot.nodes)) {
    errors.push('shot.nodes must be an array')
  } else {
    if (!validPhysics(spec.shot)) errors.push('shot physics invalid')
    if (spec.clothLead !== undefined && !(Number.isInteger(spec.clothLead) && spec.clothLead >= 0 && spec.clothLead <= spec.end))
      errors.push('clothLead invalid')
    if (!validZones(spec.shot)) errors.push('shot.lightMix or lightZone invalid')
    const count = spec.end - spec.start + 1
    if (count !== spec.time?.last - spec.time?.first + 1) errors.push('time range does not match frame count')
    const nodes = new Map()
    for (const [idx, node] of spec.shot.nodes.entries()) {
      if (!isObj(node) || typeof node.id !== 'string' || !node.id || nodes.has(node.id)) {
        errors.push(`shot.nodes[${idx}].id must be a unique non-empty string`)
        continue
      }
      if (typeof node.kind !== 'string' || !node.kind) errors.push(`shot.nodes[${idx}].kind is missing`)
      if (!validPerformance(node)) errors.push(`shot.nodes[${idx}].direction invalid`)
      if (node.air != null) {
        const air = node.air
        if (node.kind !== 'group' || node.lightRig || !isObj(air) ||
            typeof air.color !== 'string' || air.color.length !== 7 || !air.color.startsWith('#') ||
            ![...air.color.slice(1)].every(c => '0123456789abcdef'.includes(c.toLowerCase())) ||
            (air.shape !== undefined && !airSpec.properties.shape.enum.includes(air.shape)) ||
            airNumbers.some(([key, r]) => (air[key] !== undefined || airSpec.required.includes(key)) &&
              (!Number.isFinite(air[key]) || air[key] < r.minimum || air[key] > r.maximum)))
          errors.push(`shot.nodes[${idx}].air invalid`)
      }
      for (const surface of [node, ...(Array.isArray(node.finishes) ? node.finishes : [])]) {
        if (surface?.optics === undefined) continue
        if (!isObj(surface.optics)) errors.push(`shot.nodes[${idx}].optics must be an object`)
        else for (const [key, rule] of detailRules) {
          const value = surface.optics[key]
          if (value !== undefined && (!Number.isFinite(value) || value < rule.minimum || value > rule.maximum))
            errors.push(`shot.nodes[${idx}].optics.${key} out of range`)
        }
      }
      nodes.set(node.id, node.kind)
      if (!isObj(spec.motion) || !Object.hasOwn(spec.motion, node.id)) errors.push(`missing motion.${node.id}`)
    }
    if (Array.isArray(spec.cameras)) {
      if (spec.cameras.length !== count) errors.push('cameras must contain one entry per frame')
      for (const [i, id] of spec.cameras.entries()) {
        if (nodes.get(id) !== 'camera') {
          errors.push(`cameras[${i}] references invalid camera "${id}"`)
          break
        }
      }
    }
    if (isObj(spec.motion)) {
      for (const [id, poses] of Object.entries(spec.motion)) {
        if (!nodes.has(id)) errors.push(`motion.${id} references unknown node`)
        if (!Array.isArray(poses) || !poses.length || (poses.length !== 1 && poses.length !== count)) {
          errors.push(`motion.${id} must have one or ${count} samples`)
          continue
        }
        const kind = nodes.get(id)
        for (let i = 0; i < poses.length; i++) {
          const v = poses[i]
          if (!isObj(v) || vectors.some(([k, size]) => !isVec(v[k], size)) ||
              scalars.some(k => v[k] !== undefined && !Number.isFinite(v[k])) ||
              (kind === 'camera' && !(v.lens > 0 && Number.isFinite(v.focus))) ||
              (['area', 'sun', 'point', 'spot'].includes(kind) && !Number.isFinite(v.power))) {
            errors.push(`invalid pose at motion.${id}[${i}]`)
            break
          }
        }
      }
    }
    const regions = spec.faceRegions
    if (regions !== undefined && (!Array.isArray(regions) || ![1, count].includes(regions.length) ||
        regions.some(frame => !Array.isArray(frame) || frame.some(rect => !isVec(rect, 3))))) {
      errors.push('invalid faceRegions')
    }
  }

  if (!Array.isArray(spec.resolution) || spec.resolution.length !== 2
    || !Number.isInteger(spec.resolution[0]) || spec.resolution[0] < 1
    || !Number.isInteger(spec.resolution[1]) || spec.resolution[1] < 1) {
    errors.push('resolution must be [width, height] positive integers')
  }

  if (!Number.isInteger(spec.start) || spec.start < 0) errors.push('start must be a non-negative integer')
  if (!Number.isInteger(spec.end) || spec.end < spec.start) errors.push('end must be an integer >= start')
  if (typeof spec.device !== 'string' || !spec.device) errors.push('device must be a non-empty string')
  if (!Number.isInteger(spec.samples) || spec.samples < 1) errors.push('samples must be a positive integer')
  if (!VALID_PROFILES.has(spec.profile)) {
    errors.push(`profile must be one of ${[...VALID_PROFILES].join(', ')}`)
  }
  if (!isObj(spec.motion)) errors.push('motion must be an object')
  if (!Array.isArray(spec.cameras) || spec.cameras.length === 0) errors.push('cameras must be a non-empty array')

  if (spec.rigSources !== undefined) {
    if (!isObj(spec.rigSources)) {
      errors.push('rigSources must be an object')
    } else {
      for (const [rigName, rec] of Object.entries(spec.rigSources)) {
        if (!isObj(rec) || typeof rec.source !== 'string' || !rec.source) {
          errors.push(`rigSources.${rigName}.source must be a non-empty string`)
        } else if (isObj(spec.dependencies) && !(rec.source in spec.dependencies)) {
          errors.push(`rigSources.${rigName}.source "${rec.source}" missing from dependencies`)
        }
        if (!isObj(rec) || !Number.isInteger(rec.header) || rec.header < 0) {
          errors.push(`rigSources.${rigName}.header must be a non-negative integer`)
        }
        if (!isObj(rec) || !Number.isInteger(rec.bytes) || rec.bytes < 0) {
          errors.push(`rigSources.${rigName}.bytes must be a non-negative integer`)
        }
        if (!isObj(rec) || typeof rec.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(rec.sha256)) {
          errors.push(`rigSources.${rigName}.sha256 must be a 64-char hex sha256`)
        }
      }
    }
  }

  return { ok: errors.length === 0, errors }
}
