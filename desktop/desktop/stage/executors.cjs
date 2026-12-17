// Execution boundary shared by the queue and future native renderers.
// A backend owns its implementation and returns verified artifacts only.
// Never allow a request to supply a binary, module path or launch arguments.
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { digest } = require('./masters.cjs')
const { rates, passes, views, filmFilters } = require('./delivery.mjs')
const cycles = require('./worker.cjs')
const { stageGpu } = require('../machine-defaults.cjs')

// Both reconstruction paths share the OpenCL driver. Include it in both
// digests, but keep review-only shaders outside the transport identity.
const reviewFiles = [
  'air-review.cjs',
  'reconstruction.py',
  'neural.py',
  ...cycles.neuralKernels.filter((name) => !cycles.linearKernels.includes(name)),
]
const inputs = [
  'engine-bundle.cjs',
  ...require('./engine-bundle.cjs').runtime,
  '../../shared/schemas/validate-shot.mjs',
  'portrait.py',
  'grounding.py',
  'output.py',
  'transport.py',
  'variance.py',
  'sampling_gpu.py',
  'sampling.cl',
  'exr_blocks.py',
  'pass_cache.py',
  'linear.py',
  ...cycles.linearKernels,
  'worker.cjs',
  ...reviewFiles,
  'bake.mjs',
  'lock-surface.mjs',
  'glb.cjs',
  'pose.mjs', 'stance.mjs', 'gesture.mjs', 'articulation.mjs',
  'direction-schema.mjs',
  'direction.mjs',
  'acting.mjs',
  'lighting.mjs', 'light-zones.mjs',
  'dynamics.mjs', 'secondary.mjs', 'follow-motion.mjs', 'motion-cache.mjs', 'physics-schema.mjs', 'surface-physics.mjs', 'hand-clearance.mjs', 'rig-report.mjs',
  'timeline.mjs',
  'world.mjs',
  'material.mjs',
  'character.mjs',
  'character-files.mjs',
  'finish.mjs',
  'iris.mjs',
  'iris-glb.mjs',
  'delivery.mjs',
]
const hashes = new Map(inputs.map(name => [name, digest(readFileSync(path.join(__dirname, name)))]))
const version = digest(inputs.map(name => hashes.get(name)).join(''))
const transportVersion = digest(inputs.filter(name => !reviewFiles.includes(name)).map(name => hashes.get(name)).join(''))
// v3 keeps the existing transport shading and both reconstruction branches
// for scenes without the new material inputs. Never migrate another filter
// or silently accept a future unverified renderer.
const linearV1 = '78f0af2742cd4fb27e94b61f78f406d1a2bef2c8f1c11fa6346e242bfa341cb6'
const linearV2 = 'cab9cbd7e490a9d7ed77f341f3eb03e61d2bb3ec0f4e35e901df05e0e847c75e'
const contactV3 = 'd6ee4a14fb9099d5a7b10fb722768e92fbc42e58481dd29f40f26ddb379de728'
const reviewUpdate = 'f7b33e23b10a4637deea6d07a5c7a8f9ed6556ca5f4c1c90fc09be7b7147a686'
const transportV3 = '0bc6d14b0d4c7eef5a9e516e90af9b390e037f0d2335be69fa8f0fa76a347b63'
// v4 overlaps independent frames and changes the SHA-256 provider. Restrict
// reuse to the exact builds verified against v3, including the old clip IDs.
const transportV4 = '06618210325bdcde0acc0de16c06273276c9626f56a0ba28878d72f4d89d5625'
const reviewV4 = '7bb5194199de22c31609e34e1b21c681f8094412dbcb81a209f7901ade28c5c3'
// v5 keeps the complete v4 pass set and light tree for old locks. A new
// sampling choice must never be accepted under a pre-v5 fingerprint.
const transportV5 = 'cee1d41c8a8d517e037e57d77221ffbeadfd3d1b37cc54bf3d7f72c5b9dfe020'
const reviewV5 = '3b3b13826081b60b4b2437f025e5f6c824a59dd702a8f84a73b99a4b06d13d75'
// A v5 repair keeps its original cubic volume domains. Only fresh classic
// transport jobs use the tighter bounds. Transfer scheduling is independent.
const transportV6 = '38d546e8daee047e2196cf658c840682eb8b20ae423818d1ff5df8f5161fbcc1'
const reviewV6 = '6166b3f765f230a5c5ddec41a56cc84c39f6c888ae4cf4fffa19ee60e76be2c7'
// v7 keeps pass reuse off for old snapshots and reproduces each snapshot's
// original archive mask and volume geometry.
const transportV7 = '9fd2fe16dc552bd2412e9b87e18b4440165c09479d5ca9e5cfd449bf7e15f74f'
const reviewV7 = 'ee53feaf1585ca07b28421123fadaf665b14f3e07e622f5d03898207c84ff1f5'
// v8 changes scanline I/O, not Cycles shading. Reuse the exact v7 path
// inputs only for these two builds. Keep the original writer for old jobs.
const transportV8 = 'f8128c34b7ace618a8be7e169107c577bdb7f8f0aeba0cda8fd0665fd9af7054'
const reviewV8 = 'd952bf5bec16fcac8da825fa70b37a60dd8c65ad1eaa1c1486dddae4280ce702'
// v9 adds a transfer hint to the pair receipt. EXR and Cycles inputs
// remain compatible with v8, including its v7 path cache.
const transportV9 = 'f90aa493796945a776889bbbfe31f065c0e3e2ee31e3e60ab0bb2b27cda2c530'
const reviewV9 = '9060905ab7c81dcebf52c450bcb04406533a94b07cf5bf8eb1b18d76c874188b'
// Only new transport jobs run HDR on the GPU. Old repairs retain the
// original reconstruction, and both use the same immutable Cycles passes.
const transportV10 = 'd55d34901c0a00b3cdc887bf5ebd07423761a98f3acb7e5b69463b29bb194b59'
const reviewV10 = '17c66b383a5ba9683eb3782450743d571db03cd6a1406a65b8960738b2f5fc36'
// v11 changes the lossless ZIP stream. Only new jobs use the new writer.
// A v10 repair must keep GPU history and the original zlib output.
const transportV11 = '752c0d074f63a64c0144e84762ff271f46f2624f10ffe888965d8025f2e29cc4'
const reviewV11 = 'b33b787f2fb50e619de93891258cb228034850cf84bc2143ea258bf601dfda1f'
// The guided compositor has its own pass layout. Legacy repairs can keep
// their original archive only for shots unaffected by the surface changes.
const transportV12 = '73c6827b5f030c6a9c54e180558ec6d419943f597277d658bc77d871e560f93c'
const reviewV12 = '929d8229f3fb99a22044725fc30a7eda5c82742f468da261c4c47c8771d71264'
// The installed character build and v12 predate light linking. Preserve
// their verified frame identities only for scenes with unchanged inputs.
const transportCharacter = 'f833db82cc6d09b0b3510cb4d14c49b49559bf968b5c113e0432773655473d52'
const reviewCharacter = 'f2ceec3ea691f8e7bb4cf9f20a4e161a30d07c65dbd7a0e1bf4cf5d299a587e4'
const transportV13 = '3f2ee1c81bb78484a5981ff7e4f05092a023151d30b2fd99f8d1957caa820d95'
const reviewV13 = '20c5d620baa8401658a9991c8ba96c2d1bd4682575ae9e810afac6183cedd5ba'
// Linked rigid copies can change the Cycles sample sequence. Keep v13
// receipts only where the old light mask and geometry path are unchanged.
const transportV14 = '349cef4b75b3796c1c694c79b27391914371269272e797bf97825d46926c693b'
const reviewV14 = '221a0e0fa7588a245b65a1f4b187e14acb6d8f9159a77c968a4d3d5c42ca489d'
// v15 adds scoped rigs, light response controls and new contact solving.
// Keep older receipts only where none of these paths can affect the frame.
const transportV15 = 'd8339056be7018606ccdda7c353377b1cf46011a61500c2ee869d9f89205a44b'
const reviewV15 = '919e217e2bd69a20e60bc25b2507de6299a108c3ef7e27a82cbae3fc5fc8973e'
// v16 solves rigid pins in the support's local frame. Do not mix older
// world-space hits into a repaired segment, even for the same GLB.
const transportV16 = '5192d1c2f04fd64c7eb922c20bb2300c9be5cff4b5b94fe680efca2c66782b03'
const reviewV16 = '867ae87ed1dd12b9fb3151e2902dfeac4f23ad6cf81b3bf076624205f6f0b372'
// v17 exposes the same PNG encoder for asset creation. Rendered bytes
// are unchanged. Derived geometry is already covered by the GLB hash.
const transportV17 = '5caa12814d73bc98b528bccb8f6e33f71189bce53116d6c0d9de851e6376dac1'
const reviewV17 = 'acb45b575375cbe21089c3e3f590b7abf3db417ebbc6055567c4128bacd19509'
// v18 only changes Cycles paths and EXR inputs for the new indirect mode.
// A repair of that mode must never inherit an older sampling fingerprint.
const transportV18 = '56b99d19502c9587b62fb85ac79cf6182a373a8a17667d5cf74ae8a7e6eb9e3e'
const reviewV18 = '525bfd0c74a884d4b891b0b57dc08370056720ba6b5794e551ba1618523a9e92'
// The variance sidecar and the new optical passes have no v18 equivalent.
// Retain the old identity only on paths that did not acquire new inputs.
const transportV19 = '82ccffcef4488fa994637324104eb71f210e5bf769bafbbf78dbf27b4486653c'
const reviewV19 = '75dd0bf8f144d3ae3805857c4df8808fc6dcc11db5ed9359a1ae77bb4d1b34b9'
// Only GPU variance needs the history guide and texture channel. Keep
// existing v19 receipts usable for the unchanged sampling/optical paths.
const transportV20 = '84c0d4f8e94f6556851cd064640503efb3cf97d7f3b391ea8918efc9517c8e4b'
const reviewV20 = 'ca87e2e3ea68f83afd52c9089c557d0291f8854b279e406edd3e24124a8fabee'
// v21 adds optional fringe geometry and deformation. Compression of a
// remote still changes PNG bytes, so only reuse older HDR movie receipts.
const transportV21 = 'df1b5554fd8d8d7cbaf422ddf144861dfd7c091801f2c84e193e11b3c942ab7d'
const reviewV21 = '7c29639eb17146caa026bebec16b6bd8089d221f2f0b6f92700f343be9b7552e'
// Reflection revision 2 first shipped with v22. Older receipts replay
// the original kernel, including v21 still images.
const transportV22 = '46913f2486ee206fe67ee0fd9b457a8507e0a5396b7a9a309476b1e56332ccbc'
const reviewV22 = '422e7c0112ac5cfdb8ec7b6e37ce575eee44a91845ffbab52f6b20db7862b28a'
// v23 adds shadow protection to GPU variance and opt-in portrait controls.
const transportV23 = 'bec9e9844d7e0a425534e8be303135c762d51d5db8c0a89e27b4d7b3525b988e'
const reviewV23 = 'cbb8443005b0664b6451ad8c39a4e417ddd5c658d5ead23d0605d86550ee0322'
// v24 keeps legacy projection, lighting and sampling when no direction is bound.
const transportV24 = '69b37e8f6675984aab5ad66e20c2664c1456faf14a3aca4011384368ba4ba286'
const reviewV24 = 'b3f7c15cf84916187769bf5b862590eae825f9f18a53e8fe9a40db20996be231'
// v25 interpolates overlapping acting cues and smooths automatic gains.
const transportV25 = 'e9b61f16ad63e155c4da19e474a46e1f3bce6d051aa039194a8b427e18e14359'
const reviewV25 = 'ac9701dad6da22030eb42ecfb8ee674bdbf502bb140812c33125bd00f33e213d'
// v26 splits the adapter and validates the exchange without changing shading.
const transportV26 = 'addf6dcd2554ad63289925beceb46b11387a6b5df8cf1d0f68fb1ce5094bb163'
const reviewV26 = '59e49bf2c933243f7b3098f11c4eb72b8f8cf82806414d357fbbe7d4a8ee6d59'
// v27 adds type annotations to the shot validator only. Pin both hashes
// so future changes to validation or rendering still invalidate the cache.
const transportV27 = '24be9d470169ab6197e10d21a3828b6bdf73b88f8f65de623dba384ae834560c'
const reviewV27 = '98eab23752888aa3c0e8acc3690c0b9745007991512cbbcafcedd9456df0a318'
// Keep this tied to the archived kernel revision, not the current build.
function reflectionRevision(locked) {
  if ([transportV20, transportV21].includes(locked)) return undefined
  return transportV22 === locked ? 2 : 3
}
// Intermediate gains require independent visibility on the glossy lamp.
function compatibleV15(shot) {
  return shot?.nodes.every(n => !n.support?.pin && !(n.reflectionGain > 0 && n.reflectionGain < 1) &&
    !n.finishes?.some(f => f.iris || f.glint != null))
}
function unchangedLighting(shot) {
  return shot?.nodes.every(n => !n.support && !n.air && !n.receiver)
}
function legacyScene(shot) {
  return unchangedLighting(shot) && shot.nodes.every(n => !n.direction && !n.lightRig && !n.lightMode && !n.roundLight && n.spread == null &&
    !n.characterLook && !n.finishes?.length && !n.microNormal && !n.replaceMaps &&
    n.optics?.roughness == null && n.optics?.metallic == null)
}
function resolveVersion(previous, settings, shot) {
  const hdr = ['guided', 'transport'].includes(settings?.filmFilter)
  if (hdr ? transportVersion === transportV27 && [transportV26, transportV25, transportV24].includes(previous) :
      version === reviewV27 && [reviewV26, reviewV25, reviewV24].includes(previous)) return previous
  if (shot?.nodes?.some(n => n.direction || n.surfacePhysics || n.secondary)) return hdr ? transportVersion : version
  if (hdr ? transportVersion === transportV27 && previous === transportV23 :
      version === reviewV27 && previous === reviewV23) return previous
  if (shot?.nodes?.some(n => n.hairGuard || n.finishes?.some(({ portrait: p }) =>
    p?.rounding || p?.fit || p?.pigment || p?.complexion))) return hdr ? transportVersion : version
  if (hdr ? transportVersion === transportV27 && previous === transportV22 :
      version === reviewV27 && previous === reviewV22) return previous
  if (hdr ? transportVersion === transportV27 && previous === transportV21 :
      version === reviewV27 && previous === reviewV21) return previous
  if ((hdr && settings.frame != null) ||
      shot?.nodes?.some(n => n.finishes?.some(f => f.portrait?.curves && (f.portrait.taper || f.portrait.sway))))
    return hdr ? transportVersion : version
  if (hdr ? transportVersion === transportV27 && previous === transportV20 :
      version === reviewV27 && previous === reviewV20) return previous
  if (settings?.sampling === 'varianceGpu') return transportVersion
  if (shot?.nodes?.some(n => n.finishes?.some(f => f.portrait))) {
    // v19 already rendered portrait shading, but no geometry or skin masks.
    if (!shot.nodes.some(n => n.finishes?.some(f => f.portrait?.curves || f.portrait?.zones)) &&
        (hdr ? transportVersion === transportV27 && previous === transportV19 :
          version === reviewV27 && previous === reviewV19)) return previous
    return hdr ? transportVersion : version
  }
  if (transportVersion === transportV27 && previous === transportV19 &&
      ['guided', 'transport'].includes(settings?.filmFilter)) return previous
  if (['variance', 'eyes'].includes(settings?.sampling)) return transportVersion
  if (transportVersion === transportV27 && previous === transportV18 &&
      ['guided', 'transport'].includes(settings?.filmFilter)) return previous
  if (settings?.sampling === 'indirect') return transportVersion
  const compatible = compatibleV15(shot) && shot.nodes.every(n => !n.lightRig?.scope && !n.excludeReceiver &&
    !n.support && n.reflectionGain == null && !n.hideTransmission)
  if (transportVersion === transportV27 && [transportV17, transportV16].includes(previous) &&
      ['guided', 'transport'].includes(settings?.filmFilter)) return previous
  if (transportVersion === transportV27 && previous === transportV15 &&
      ['guided', 'transport'].includes(settings?.filmFilter) && compatibleV15(shot)) return previous
  const sameTransport = transportVersion === transportV27 && compatible
  const sameReview = version === reviewV27 && compatible
  if (sameTransport && ['guided', 'transport'].includes(settings?.filmFilter)) {
    if (previous === transportV14) return previous
    if (previous === transportV13 && unchangedLighting(shot)) return previous
    if ([transportCharacter, transportV12].includes(previous) && legacyScene(shot)) return previous
  }
  if (settings?.filmFilter === 'guided') return transportVersion
  if (previous === version) return version
  if (version === reviewV27 && [reviewV19, reviewV18, reviewV17, reviewV16].includes(previous)) return previous
  if (version === reviewV27 && previous === reviewV15 && compatibleV15(shot)) return previous
  if (sameReview && previous === reviewV14) return previous
  if (sameReview && previous === reviewV13 && unchangedLighting(shot)) return previous
  if (sameReview && [reviewCharacter, reviewV12].includes(previous) && legacyScene(shot)) return previous
  if (sameReview && settings?.lightSampling === undefined && legacyScene(shot) &&
      [reviewV11, reviewV10, reviewV9, reviewV8, reviewV7, reviewV6, reviewV5, reviewV4, reviewUpdate].includes(previous))
    return previous
  if (version === linearV2 && previous === linearV1) return linearV1
  if (settings?.filmFilter === 'transport' && !settings.temporal && settings.sampling !== 'neural') {
    if (sameTransport && legacyScene(shot) &&
        [transportV11, transportV10, transportV9, transportV8, transportV7, transportV6, transportV5].includes(previous)) return previous
    if (sameTransport && legacyScene(shot) && settings.lightSampling === undefined &&
        [linearV1, linearV2, contactV3, reviewUpdate, transportV3, transportV4].includes(previous))
      return previous
    return transportVersion
  }
  return version
}

const registry = new Map()
function register(backend) {
  if (
    registry.has(backend.id) ||
    !backend.version ||
    typeof backend.render !== 'function' ||
    typeof backend.preflight !== 'function'
  )
    throw Error('渲染执行端无效')
  registry.set(backend.id, Object.freeze(backend))
}
register({
  id: 'cycles',
  name: 'Cycles',
  version,
  capabilities: {
    rates,
    passes,
    views,
    devices: stageGpu ? ['remote', 'auto'] : ['local', 'remote', 'together', 'auto'],
    requiredGpu: stageGpu,
    resume: true,
    sampling: ['profile', 'efficient', 'uniform', 'neural', 'indirect', 'eyes', 'variance', ...(stageGpu ? ['varianceGpu'] : [])],
    lightSampling: ['tree', 'classic'],
    reviewLightSampling: true,
    direction: true,
    contactSupport: true,
    contactPin: true,
    areaRayVisibility: true,
    localAir: true,
    filmFilters: Object.keys(filmFilters),
    temporal: true,
    sceneVersion: 2,
    masterLayouts: ['cinema41'],
    temporalModes: ['linear'],
    outputRange: true,
    prores: true,
  },
  resolveVersion,
  async preflight(context) {
    if (!stageGpu && context.settings.device !== 'remote') return cycles.preflight(context)
    const started = Date.now()
    // Retry only the read-only probe. An offline pinned node must leave
    // the job resumable without switching the render device.
    for (let attempt = 0; ; attempt++) {
      try {
        const backend = await cycles.preflight(context)
        return { ...backend, probeMs: Date.now() - started, probeAttempts: attempt + 1 }
      } catch (error) {
        if (context.signal.aborted) throw error
        if (attempt || !context.host) {
          if (!stageGpu || error.code === 'ENOSPC') throw error
          throw Object.assign(new Error(error.message, { cause: error }), { code: 'STAGE_GPU_UNAVAILABLE' })
        }
      }
      context.progress?.(0, '重试渲染节点')
      await delay(2000, undefined, { signal: context.signal })
    }
  },
  render(context) {
    const locked = context.snapshot.executor.version
    if (resolveVersion(locked, context.settings, context.shot) !== locked) throw Error('渲染执行端版本已变化')
    const guided = context.settings.filmFilter === 'guided'
    const archiveV3 = [transportVersion, transportV26, transportV25, transportV24, transportV23, transportV22, transportV21, transportV20, transportV19, transportV18, transportV17, transportV16, transportV15, transportV14, transportV13, transportCharacter, transportV12, transportV11].includes(locked)
    const blockArchive = archiveV3 || [transportV10, transportV9, transportV8].includes(locked)
    const sharedPaths = !guided && !['indirect', 'variance', 'varianceGpu'].includes(context.settings.sampling) && legacyScene(context.shot) &&
      [transportV27, transportV26, transportV25, transportV24, transportV23, transportV22, transportV21, transportV20, transportV19, transportV18, transportV17, transportV16, transportV15, transportV14, transportV13, transportV12, transportV11, transportV10, transportV9, transportV8, transportV7].includes(locked)
    return cycles.render({
      ...context,
      linearRevision: locked === linearV1 ? 1 : 2,
      directionRevision: [transportV24, reviewV24].includes(locked) ? 1 : 2,
      reflectionRevision: context.settings.sampling === 'varianceGpu' ? reflectionRevision(locked) : undefined,
      linearGpu: archiveV3 || locked === transportV10,
      prunePasses: blockArchive || [transportV7, transportV6, transportV5].includes(locked),
      boundVolumes: blockArchive || [transportV7, transportV6].includes(locked),
      pathRevision: sharedPaths ? transportV7 : blockArchive ? locked : undefined,
      archiveVersion: archiveV3 ? 3 : blockArchive ? 2 : undefined,
    })
  },
})
function executor(id = 'cycles') {
  if (!registry.has(id)) throw Object.assign(Error('渲染执行端不可用'), { status: 422 })
  return registry.get(id)
}
const capabilities = () =>
  [...registry.values()].map(({ id, name, version, capabilities }) => ({ id, name, version, ...capabilities }))
module.exports = { executor, register, capabilities }
