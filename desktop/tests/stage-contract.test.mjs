import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { validateShotSpec } from '../shared/schemas/validate-shot.mjs'
import { clock, frameCount, usesHdr } from '../desktop/stage/delivery.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pyValidator = path.join(root, 'shared', 'schemas', 'validate_shot.py')

function runPythonValidator(spec) {
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-shot-schema-'))
  const file = path.join(dir, 'shot.json')
  writeFileSync(file, JSON.stringify(spec), 'utf8')
  try {
    execFileSync('python3', ['-B', pyValidator, file], { stdio: 'pipe' })
    return { ok: true, stderr: '' }
  } catch (error) {
    return { ok: false, stderr: error.stderr?.toString('utf8') || error.message }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function sampleValidShot() {
  return {
    sceneVersion: 2,
    space: { units: 'm', up: 'Y', handedness: 'right', rotation: 'xyzw', lens: 'mm', color: 'sRGB' },
    time: { ticksPerSecond: 30, rate: '24', first: 0, last: 23, ticksPerFrame: 1.25 },
    dependencies: {
      'actor.glb': { id: 'asset-1', sha256: 'a'.repeat(64) },
    },
    shot: {
      nodes: [
        { id: 'cam-1', kind: 'camera' },
        { id: 'actor-1', kind: 'model', asset: 'actor.glb' },
      ],
    },
    delivery: { rate: '24', still: false, master: true, sampling: 'varianceGpu' },
    resolution: [1920, 1080],
    preroll: false,
    start: 0,
    end: 23,
    device: 'OPTIX',
    samples: 128,
    profile: 'feature',
    motion: {
      'cam-1': [{ p: [0, 1.5, 3], q: [0, 0, 0, 1], s: [1, 1, 1], lens: 50, focus: 3 }],
      'actor-1': [{ p: [0, 0, 0], q: [0, 0, 0, 1], s: [1, 1, 1] }],
    },
    cameras: Array(24).fill('cam-1'),
  }
}

test('shot.v2.schema.json is valid JSON describing sceneVersion 2', () => {
  const schema = JSON.parse(readFileSync(path.join(root, 'shared', 'schemas', 'shot.v2.schema.json'), 'utf8'))
  assert.equal(schema.oneOf[1].properties.sceneVersion.const, 2)
})

test('Node and Python shot.v2 validators accept valid shot and convert payloads', () => {
  const valid = sampleValidShot()
  assert.deepEqual(validateShotSpec(valid), { ok: true, errors: [] })
  assert.equal(runPythonValidator(valid).ok, true)

  const convert = { convert: 'input.fbx' }
  assert.deepEqual(validateShotSpec(convert), { ok: true, errors: [] })
  assert.equal(runPythonValidator(convert).ok, true)
})

test('Node and Python shot.v2 validators reject contract drift identically', () => {
  const broken = sampleValidShot()
  broken.sceneVersion = 1
  broken.space.up = 'Z'
  broken.cameras = ['missing-cam']
  broken.rigSources = {
    'rig-0.glb': { source: 'missing.glb', header: 10, bytes: 100, sha256: 'not-a-sha' },
  }

  const nodeRes = validateShotSpec(broken)
  assert.equal(nodeRes.ok, false)
  assert.ok(nodeRes.errors.some((e) => e.includes('sceneVersion')))
  assert.ok(nodeRes.errors.some((e) => e.includes('space.up')))
  assert.ok(nodeRes.errors.some((e) => e.includes('missing-cam')))
  assert.ok(nodeRes.errors.some((e) => e.includes('rigSources.rig-0.glb')))

  const pyRes = runPythonValidator(broken)
  assert.equal(pyRes.ok, false)
  assert.match(pyRes.stderr, /sceneVersion/)
  assert.match(pyRes.stderr, /space\.up/)
  assert.match(pyRes.stderr, /missing-cam/)
  assert.match(pyRes.stderr, /rigSources\.rig-0\.glb/)
})

test('real bake validates a partial take and rejects corruption beyond the first pose', async () => {
  const { blankShot } = await import('../desktop/stage/timeline.mjs')
  const { bake } = await import('../desktop/stage/bake.mjs')
  const { copyEngine, engineFiles } = await import('../desktop/stage/engine-bundle.cjs')
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-exchange-'))
  try {
    const shot = blankShot()
    await copyEngine(dir)
    for (const name of engineFiles) assert.ok(readFileSync(path.join(dir, name)).length)
    await bake(shot, {}, dir, 30, 7, 9, [1280, 720], 'OPTIX', 8, 'standard', { rate: '24' })
    const file = path.join(dir, 'shot.json')
    const take = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(take.time.first, 7)
    assert.equal(take.cameras.length, 3)
    const check = () => execFileSync('python3', ['-B', path.join(dir, 'validate_shot.py'), file], { stdio: 'pipe' })
    check()
    const id = take.cameras[0]
    take.motion[id] = [take.motion[id][0], { p: null }, take.motion[id][0]]
    writeFileSync(file, JSON.stringify(take))
    assert.ok(validateShotSpec(take).errors.includes(`invalid pose at motion.${id}[1]`))
    assert.throws(check, /invalid pose at motion/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Stage3D delivery clock & frameCount invariants hold', () => {
  assert.equal(clock('24').fps, 24)
  assert.equal(clock('30').fps, 30)
  assert.equal(frameCount({ duration_seconds: 5 }, { rate: '24' }), 120)
  assert.equal(frameCount({ duration_seconds: 5 }, { rate: '30', frame: 0 }), 1)
  assert.equal(usesHdr('transport'), true)
  assert.equal(usesHdr('guided'), true)
  assert.equal(usesHdr('default'), false)
})
