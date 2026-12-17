import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { validateShotSpec } from '../shared/schemas/validate-shot.mjs'
import assistant from '../desktop/stage/assistant.cjs'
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

test('surface contact slots are disjoint and accept fold-only garments without changing shaders', async () => {
  const { surfaceDefaults, drapeDefaults, layerDefaults, lockDefaults, validSurfaceSlots } = await import('../desktop/stage/surface-physics.mjs')
  const spec = sampleValidShot(), node = spec.shot.nodes[1]
  node.finishes = [{slot: 2, style: 'hair'}]
  node.characterLook = {slots: [{slot: 0, role: 'skin'}, {slot: 1, role: 'fabric'}]}
  const config = node.surfacePhysics = surfaceDefaults(node)
  const valid = expected => {
    assert.equal(validateShotSpec(spec).ok, expected)
    assert.equal(runPythonValidator(spec).ok, expected)
  }
  valid(true)
  assert.equal(validSurfaceSlots(config, {materials: ['body','cloth']}), false)
  config.drape = drapeDefaults()
  config.fibreCollision = true
  valid(false)
  config.fibreDynamics = .7
  valid(false)
  node.finishes[0].portrait = {curves: 1200}
  config.drape.anchors = [4]
  config.drape.follow = [3]
  config.drape.pinBones = ['Chest']
  const model = { materials:Array(5).fill('fabric'), joints:['Chest'] }
  assert.equal(validSurfaceSlots(config,model), true)
  assert.equal(validSurfaceSlots(config,{...model, joints:['Other']}), false)
  config.drape.selfCollision = layerDefaults()
  config.lockDynamics = {...lockDefaults(), layers:.85}
  node.direction = {gesture:.6, articulation:.85}
  valid(false)
  const { chainDefaults, motionDefaults } = await import('../desktop/stage/rig-report.mjs')
  node.secondary = motionDefaults([chainDefaults('hair',['Root','Tip'])])
  valid(true)
  config.lockDynamics.layers = 1.2
  valid(false)
  config.lockDynamics.layers = .85
  config.drape.selfCollision.thickness = 0
  valid(false)
  config.drape.selfCollision = layerDefaults()
  delete config.lockDynamics
  delete node.secondary
  node.finishes.push({slot: 1, style: 'cloth', simulate: true})
  valid(false)
  node.finishes.pop()
  config.drape.follow = [1]
  valid(false)
  delete node.finishes[0].portrait
  delete config.drape
  delete config.fibreDynamics
  delete config.fibreCollision
  config.hair.push(1)
  valid(false)
  config.hair = []
  config.skin = []
  valid(true)
  config.reach = config.gap
  valid(false)
  assert.deepEqual(node.finishes, [{slot: 2, style: 'hair'}])
})

test('environment slots preserve packed maps, other slots and character looks', () => {
  const spec = sampleValidShot()
  const node = spec.shot.nodes[1]
  node.finishes = [{ slot: 1, style: 'optics', optics: { coat: .5 } }]
  const asset = { id: node.asset, surfaces: [{ used: true, mr: true, normal: true }] }
  const edit = { op: 'environment', id: node.id, values: { slot: 0, preset: 'pavement', detail: { dust: .1 } } }
  const apply = () => assistant.plan({ shots: { s: spec.shot } }, { id: 's' }, { edits: [edit] }, [asset]).shot
  spec.shot = apply()
  const [old, road] = spec.shot.nodes[1].finishes
  assert.deepEqual(old, node.finishes[0])
  assert.equal(road.optics.roughness, undefined)
  assert.equal(road.optics.metallic, undefined)
  assert.equal(road.optics.dust, .1)
  assert.ok(road.optics.wetness > 0)
  assert.ok(validateShotSpec(spec).ok && runPythonValidator(spec).ok)
  road.optics.detailScale = 0
  assert.ok(!validateShotSpec(spec).ok && !runPythonValidator(spec).ok)
  spec.shot.nodes[1].characterLook = { slots: [] }
  assert.throws(apply, /环境物体/)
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

test('environment rigs isolate floor lighting and trim keyed reflections independently', async () => {
  const { blankShot } = await import('../desktop/stage/timeline.mjs')
  const { bake } = await import('../desktop/stage/bake.mjs')
  const target = { id: 'shot', duration_seconds: 1 }
  const edit = (shot, id, values) => assistant.plan({ shots: { shot } }, target,
    { edits: [{ op: 'lighting', id, values }] }).shot
  const shot = edit(blankShot(), 'floor', { preset: 'street', span: 2 })
  const group = shot.nodes.find(n => n.lightRig)
  const lamps = shot.nodes.filter(n => n.parent === group.id)
  const strip = lamps.find(n => n.lightMode === 'reflection')
  strip.keys = [{ f: 0, power: 6 }]
  lamps.at(-1).locked = true
  const adjusted = edit(shot, group.id, { reflectionStops: -1 })
  for (const lamp of lamps) {
    const next = adjusted.nodes.find(n => n.id === lamp.id)
    if (lamp === strip) {
      assert.equal(next.power, lamp.power / 2)
      assert.equal(next.keys[0].power, 3)
    } else assert.deepEqual(next, lamp)
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-light-'))
  try {
    await bake(adjusted, {}, dir, 30, 0, 0, [1280, 720], 'OPTIX', 8, 'standard', { rate: '24' })
    const take = JSON.parse(readFileSync(path.join(dir, 'shot.json'), 'utf8'))
    for (const lamp of lamps)
      assert.equal(take.shot.nodes.find(n => n.id === lamp.id).receiver, 'floor')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('local air keeps legacy falloff, drops hidden volumes and validates both sides of bake', async () => {
  const { blankShot } = await import('../desktop/stage/timeline.mjs')
  const { bake } = await import('../desktop/stage/bake.mjs')
  const { airFields, airPresets } = await import('../desktop/stage/air.mjs')
  const { localAir } = JSON.parse(readFileSync(path.join(root, 'shared/schemas/shot.v2.schema.json'))).$defs
  for (const [key, [, min, max]] of Object.entries(airFields)) {
    assert.deepEqual(localAir.properties[key], { type: 'number', minimum: min, maximum: max })
  }
  const edits = ['soft', 'dusk', 'floor'].map(id => ({
    op: 'add', kind: 'group', id: 'air-' + id, values: { air: { preset: id } },
  }))
  const { shot } = assistant.plan({ shots: { s: blankShot() } }, { id: 's' }, { edits })
  shot.nodes.at(-1).hidden = true
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-air-'))
  try {
    await bake(shot, {}, dir, 30, 0, 0, [1280, 720], 'OPTIX', 8, 'standard', { rate: '24' })
    const take = JSON.parse(readFileSync(path.join(dir, 'shot.json'), 'utf8'))
    const [legacy, dusk, hidden] = take.shot.nodes.slice(-3)
    assert.deepEqual(legacy.air, airPresets.soft[1])
    assert.equal(hidden.air, undefined)
    assert.equal(dusk.air.shape, 'box')
    assert.ok(validateShotSpec(take).ok && runPythonValidator(take).ok)
    dusk.air.transition = 0
    assert.ok(!validateShotSpec(take).ok && !runPythonValidator(take).ok)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('air reviews require matching content, device and intact bytes', async () => {
  const { airReview, eligible } = await import('../desktop/stage/air-review.cjs')
  const { readdirSync } = await import('node:fs')
  const dir = mkdtempSync(path.join(tmpdir(), 'framemark-review-'))
  try {
    const shot = { nodes: [{ kind: 'group', air: { distance: 4 } }] }
    assert.ok(eligible(shot, { sampling: 'efficient' }))
    for (const setting of [{ temporal: true }, { master: true }, { prores: true }, { filmFilter: 'transport' }])
      assert.ok(!eligible(shot, setting))
    const review = airReview(dir, { fingerprint: 'a' }, ['gpu', 'v1'])
    const image = Buffer.from('original')
    await review.write(image)
    assert.deepEqual(await review.read(), image)
    assert.equal(await airReview(dir, { fingerprint: 'b' }, ['gpu', 'v1']).read(), undefined)
    assert.equal(await airReview(dir, { fingerprint: 'a' }, ['gpu', 'v2']).read(), undefined)
    const cache = path.join(dir, 'stage-cache', 'volume-reviews')
    writeFileSync(path.join(cache, readdirSync(cache)[0]), Buffer.alloc(40))
    assert.equal(await review.read(), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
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

test('zone mix preserves scoped lights, neutral children and animated specular energy', () => {
  const spec = sampleValidShot()
  const edits = [
    { op: 'world', values: { lightMix: { preset: 'cinema', background: [-1, 0] } } },
    { op: 'change', id: 'actor-1', values: { lightZone: 'background' } },
  ]
  spec.shot = assistant.plan({ shots: { a: spec.shot } }, { id: 'a' }, { edits }).shot
  assert.deepEqual(validateShotSpec(spec).errors, [])
  assert.ok(runPythonValidator(spec).ok)
  spec.shot.lightMix.background[1] = 5
  assert.ok(validateShotSpec(spec).errors.length)
  assert.equal(runPythonValidator(spec).ok, false)
  execFileSync('python3', ['-B', '-c', `
from stage_zones import split_zones
nodes = [
    dict(id='set', kind='group', lightZone='background'),
    dict(id='wall', kind='box', parent='set'),
    dict(id='panel', kind='model', parent='set', lightZone='neutral'),
    dict(id='key', kind='area', power=10),
    dict(id='rim', kind='area', receiver='wall'),
    dict(id='skip', kind='area', bypassZones=True),
    dict(id='local', kind='area', zoneOverride={'background': [0, 0]}),
]
mix = dict(enabled=False, background=[-1, 0])
spec = dict(shot=dict(nodes=nodes, lightMix=mix), motion=dict(key=[dict(power=10),dict(power=6)]))
assert split_zones(spec) == ({}, set())
mix['enabled'] = True
masks, ids = split_zones(spec)
assert ids == {'wall'} and masks['key'] == (('wall',), True) and len(masks) == 3
assert [n['lightMode'] for n in nodes[7:]] == ['full', 'reflection']
for n in nodes[7:]:
    assert masks[n['id']] == (('wall',), False)
    assert [p['power'] for p in spec['motion'][n['id']]] == [5, 3]
`], { cwd: path.join(root, 'desktop/stage') })
})
