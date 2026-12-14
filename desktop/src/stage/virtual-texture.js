import * as T from 'three'

const tile = 256,
  edge = 260,
  capacity = 96
const wrapCode = (mode) => (mode === T.RepeatWrapping ? 1 : mode === T.MirroredRepeatWrapping ? 2 : 0)

// The feedback and display shaders must apply identical wrap and LOD math.
// Transform first, differentiate unwrapped UVs, then address the page table.
const address = `
  uniform vec2 fmExtent, fmWrap;
  uniform float fmTail;
  float fmAddress(float x,float mode){
    if(mode==1.) return fract(x);
    if(mode==2.) return 1.-abs(mod(x,2.)-1.);
    return clamp(x,0.,1.);
  }
  vec2 fmUV(vec2 uv){
    return min(vec2(.9999999),vec2(fmAddress(uv.x,fmWrap.x),fmAddress(uv.y,fmWrap.y)));
  }
  float fmLod(vec2 uv,vec2 scale){
    vec2 dx=dFdx(uv)*fmExtent*scale.x, dy=dFdy(uv)*fmExtent*scale.y;
    return .5*log2(max(1.,max(dot(dx,dx),dot(dy,dy))));
  }`
const feedback =
  address +
  `
  varying vec2 vMapUv;
  uniform float fmId;
  uniform vec2 fmRatio;
  void main(){
    float level=floor(fmLod(vMapUv,fmRatio));
    vec2 page=floor(fmUV(vMapUv)*fmExtent/(256.*exp2(level)));
    gl_FragColor=level>=fmTail?vec4(0.):vec4(page,level,fmId)/255.;
  }`
const sample =
  address +
  `
  uniform highp sampler2DArray fmTiles;
  uniform sampler2D fmTable;
  vec4 fmLevel(sampler2D baseMap,vec2 original,float level){
    vec2 uv=fmUV(original);
    for(int i=0;i<6 && level<fmTail;i++){
      vec2 pos=uv*fmExtent/exp2(level);
      vec2 page=floor(pos/256.);
      ivec2 key=ivec2(page.x,page.y+level*(fmExtent.y/256.));
      float slot=round(texelFetch(fmTable,key,0).r*255.)-1.;
      if(slot>=0.) return textureLod(fmTiles,vec3((pos-page*256.+2.)/260.,slot),0.);
      level++;
    }
    return textureLod(baseMap,original,max(0.,level-fmTail));
  }
  vec4 fmBase(sampler2D baseMap,vec2 uv){
    float mip=fmLod(uv,vec2(1.));
    if(mip>=fmTail) return textureLod(baseMap,uv,mip-fmTail);
    float level=floor(mip);
    return mix(fmLevel(baseMap,uv,level),fmLevel(baseMap,uv,level+1.),fract(mip));
  }`

function eligible(mat) {
  const map = mat?.map,
    image = map?.image
  if (
    !mat?.isMeshStandardMaterial ||
    mat.transparent ||
    mat.alphaTest ||
    map?.channel !== 0 ||
    map.colorSpace !== T.SRGBColorSpace ||
    !(image instanceof HTMLImageElement || image instanceof ImageBitmap)
  )
    return false
  const { width, height } = image
  return (
    Math.max(width, height) >= 4096 &&
    Math.max(width, height) <= 32768 &&
    Math.min(width, height) >= 1024 &&
    T.MathUtils.isPowerOfTwo(width) &&
    T.MathUtils.isPowerOfTwo(height)
  )
}

export function virtualTextures(renderer, invalidate) {
  const bindings = new Map(),
    records = new Map(),
    resident = new Map(),
    loading = new Map()
  const ratio = { value: new T.Vector2() }
  const targets = []
  const black = new T.MeshBasicMaterial()
  black.onBeforeCompile = (shader) => (shader.fragmentShader = 'void main(){gl_FragColor=vec4(0.);}')
  let worker,
    pool,
    disabled = false,
    generation = 0,
    reading = false,
    dirty = false,
    lastScan = -Infinity,
    stamp,
    signature = ''
  let wanted = new Map(),
    feedbackCount = 0,
    serial = 0,
    deferred = false
  const free = []
  function remove(entry) {
    const { record, index, slot } = entry
    record.table.image.data[index] = 0
    record.table.needsUpdate = true
    resident.delete(entry.key)
    free.push(slot)
  }
  function pump() {
    for (const entry of wanted.values()) {
      if (loading.size >= 4) break
      const { key, record, x, y, mip } = entry
      if (record.ready && !resident.has(key) && !loading.has(key)) {
        loading.set(key, entry)
        worker.postMessage({ id: record.id, key, x, y, mip, serial: record.serial })
      }
    }
  }
  function install({ data: { key, bytes, serial } }) {
    const entry = loading.get(key)
    if (entry?.record.serial !== serial) return
    loading.delete(key)
    if (entry && wanted.has(key) && records.get(entry.record.id) === entry.record) {
      if (!free.length) {
        const old = [...resident.values()].find((item) => !wanted.has(item.key))
        if (old) remove(old)
      }
      if (free.length) {
        const slot = (entry.slot = free.pop())
        pool.image.data.set(bytes, slot * edge * edge * 4)
        pool.addLayerUpdate(slot)
        pool.needsUpdate = true
        entry.record.table.image.data[entry.index] = slot + 1
        entry.record.table.needsUpdate = true
        resident.set(key, entry)
        dirty = true
        invalidate()
      }
    }
    pump()
  }
  function start() {
    pool = new T.DataArrayTexture(new Uint8Array(edge * edge * capacity * 4), edge, edge, capacity)
    pool.colorSpace = T.SRGBColorSpace
    pool.magFilter = pool.minFilter = T.LinearFilter
    pool.needsUpdate = true
    for (let i = capacity - 1; i >= 0; i--) free.push(i)
    worker = new Worker(new URL('./texture-worker.js', import.meta.url), { type: 'module' })
    worker.onmessage = install
    worker.onerror = disable
  }
  function disable() {
    disabled = true
    clear()
    dirty = true
    invalidate()
  }
  function create(map) {
    if (!pool) start()
    let id = 1
    while (records.has(id)) id++
    if (id > 255) return
    const { image, flipY: flip, wrapS, wrapT } = map
    const wrap = [wrapCode(wrapS), wrapCode(wrapT)]
    const { width: w, height: h } = image
    const tail = Math.min(Math.log2(Math.max(w, h) / 512), Math.log2(Math.min(w, h) / tile) + 1)
    const preview = new OffscreenCanvas(w >> tail, h >> tail)
    const ctx = preview.getContext('2d')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, preview.width, preview.height)
    const table = new T.DataTexture(
      new Uint8Array((w / tile) * (h / tile) * tail),
      w / tile,
      (h / tile) * tail,
      T.RedFormat,
    )
    table.needsUpdate = true
    const uniforms = {
      fmExtent: { value: new T.Vector2(w, h) },
      fmWrap: { value: new T.Vector2(...wrap) },
      fmTail: { value: tail },
      fmTable: { value: table },
      fmTiles: { value: pool },
      fmId: { value: id },
      fmRatio: ratio,
    }
    const record = {
      id,
      preview,
      image,
      table,
      uniforms,
      flip,
      wrapS,
      wrapT,
      tail,
      used: true,
      ready: false,
      serial: ++serial,
    }
    records.set(id, record)
    createImageBitmap(image)
      .then((bitmap) => {
        if (records.get(id) !== record) {
          bitmap.close()
          return
        }
        worker.postMessage({ id, image: bitmap, flip, wrap }, [bitmap])
        record.ready = true
        pump()
      })
      .catch(() => {
        if (records.get(id) === record) disable()
      })
    return record
  }
  function unbind(mat, binding) {
    mat.map = binding.original
    delete mat.defines.STAGE_VIRTUAL
    mat.needsUpdate = true
    binding.tail.dispose()
    binding.pass.dispose()
    bindings.delete(mat)
  }
  function sync(scene, shaderHook) {
    if (disabled) return
    const used = new Set()
    for (const record of records.values()) record.used = false
    scene.traverse((obj) => {
      const mat = obj.material
      if (!obj.isMesh || !mat || mat.onBeforeCompile !== shaderHook || used.has(mat)) return
      let binding = bindings.get(mat)
      if (!binding && eligible(mat)) {
        const original = mat.map
        const record =
          [...records.values()].find(
            (r) =>
              r.image === original.image &&
              r.flip === original.flipY &&
              r.wrapS === original.wrapS &&
              r.wrapT === original.wrapT,
          ) || create(original)
        if (!record) return
        const tail = original.clone()
        tail.source = new T.Source(record.preview)
        tail.needsUpdate = true
        mat.map = tail
        mat.defines.STAGE_VIRTUAL = 1
        mat.needsUpdate = true
        const pass = new T.MeshBasicMaterial({ map: tail, side: mat.side })
        pass.onBeforeCompile = (shader) => {
          Object.assign(shader.uniforms, record.uniforms)
          shader.fragmentShader = feedback
        }
        binding = { original, tail, record, pass }
        bindings.set(mat, binding)
      }
      if (binding) {
        used.add(mat)
        binding.record.used = true
      }
    })
    for (const [mat, binding] of bindings) if (!used.has(mat)) unbind(mat, binding)
    for (const record of records.values())
      if (!record.used) {
        records.delete(record.id)
        record.table.dispose()
        worker.postMessage({ id: record.id, drop: true })
        for (const tile of resident.values()) if (tile.record === record) remove(tile)
        for (const [key, item] of loading) if (item.record === record) loading.delete(key)
      }
    generation++
    signature = ''
    wanted.clear()
    if (!records.size && pool) clear()
  }
  function patch(mat, shader) {
    const binding = bindings.get(mat)
    if (!binding || !shader.defines?.STAGE_VIRTUAL) return
    Object.assign(shader.uniforms, binding.record.uniforms)
    shader.fragmentShader =
      sample + '\n' + shader.fragmentShader.replace('#include <map_fragment>', 'diffuseColor *= fmBase(map,vMapUv);')
  }
  // Count visible pixel footprints, requesting an adjacent mip for
  // trilinear filtering. Keep the highest coverage pages when oversubscribed.
  function prioritize(images) {
    const counts = new Map()
    function add(record, x, y, mip, weight) {
      const key = record.id * 16777216 + mip * 65536 + y * 256 + x
      const found = counts.get(key)
      if (found) found.weight += weight
      else {
        const index = x + (y + (mip * record.image.height) / tile) * record.table.image.width
        counts.set(key, { key, record, x, y, mip, index, weight })
      }
    }
    for (const image of images)
      for (let i = 0; i < image.length; i += 4) {
        const record = records.get(image[i + 3])
        if (!record) continue
        const x = image[i],
          y = image[i + 1],
          mip = image[i + 2]
        add(record, x, y, mip, 1)
        if (mip + 1 < record.tail) add(record, x >> 1, y >> 1, mip + 1, 0.5)
      }
    const ordered = [...counts.values()].sort((a, b) => b.weight - a.weight)
    wanted = new Map(ordered.slice(0, capacity).map((item) => [item.key, item]))
    feedbackCount = counts.size
    pump()
    invalidate()
  }
  function scan(scene, views) {
    const previous = renderer.getRenderTarget(),
      bg = scene.background,
      shadows = renderer.shadowMap.needsUpdate
    const color = renderer.getClearColor(new T.Color()),
      alpha = renderer.getClearAlpha()
    const saved = [],
      reads = []
    try {
      renderer.shadowMap.needsUpdate = false
      scene.background = null
      renderer.setClearColor(0, 0)
      scene.traverseVisible((obj) => {
        if (!obj.material) return
        const mat = obj.material
        const binding = bindings.get(mat)
        saved.push([obj, mat, obj.layers.mask])
        if (binding) obj.material = binding.pass
        else if (
          !obj.isMesh ||
          Array.isArray(mat) ||
          mat.transparent ||
          mat.alphaTest ||
          mat.side !== T.FrontSide ||
          obj.geometry?.attributes.position?.count > 20000
        )
          obj.layers.disableAll()
        else obj.material = black
      })
      for (const [i, [cam, h]] of views.entries()) {
        const w = (h * cam.projectionMatrix.elements[5]) / cam.projectionMatrix.elements[0]
        const width = Math.max(1, Math.min(512, Math.ceil(w / 8))),
          height = Math.max(1, Math.min(512, Math.ceil(h / 8)))
        ratio.value.set(width / w, height / h)
        const target = (targets[i] ??= new T.WebGLRenderTarget(width, height, {
          minFilter: T.NearestFilter,
          magFilter: T.NearestFilter,
        }))
        target.setSize(width, height)
        renderer.setRenderTarget(target)
        renderer.clear()
        renderer.render(scene, cam)
        reads.push(
          renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, new Uint8Array(width * height * 4)),
        )
      }
    } finally {
      for (const [obj, material, mask] of saved) {
        obj.material = material
        obj.layers.mask = mask
      }
      renderer.setRenderTarget(previous)
      renderer.setClearColor(color, alpha)
      renderer.shadowMap.needsUpdate = shadows
      scene.background = bg
    }
    const token = generation
    reading = true
    Promise.all(reads)
      .then((images) => {
        if (token === generation) prioritize(images)
      })
      .catch(() => {
        if (token === generation) disable()
      })
      .finally(() => {
        reading = false
        invalidate()
      })
  }
  function update(scene, views, frame) {
    const changed = dirty
    dirty = false
    if (!bindings.size) return changed
    const next = views
      .map(([cam, h]) => [h, ...cam.matrixWorld.elements, ...cam.projectionMatrix.elements].join(','))
      .join('|')
    deferred = false
    if (frame !== stamp || signature !== next) {
      if (reading || performance.now() - lastScan < 75) {
        deferred = true
        invalidate()
      } else {
        lastScan = performance.now()
        stamp = frame
        signature = next
        scan(scene, views)
      }
    }
    return changed
  }
  function clear() {
    generation++
    for (const [mat, binding] of bindings) unbind(mat, binding)
    for (const record of records.values()) record.table.dispose()
    records.clear()
    worker?.terminate()
    pool?.dispose()
    worker = pool = null
    for (const target of targets) target.dispose()
    targets.length = free.length = 0
    resident.clear()
    loading.clear()
    wanted.clear()
    black.dispose()
    signature = ''
    feedbackCount = 0
  }
  return {
    sync,
    patch,
    originalMap: (material) => bindings.get(material)?.original,
    update,
    dispose: clear,
    release(root) {
      if (!bindings.size) return
      root.traverse(({ material }) => {
        const binding = bindings.get(material)
        if (binding) unbind(material, binding)
      })
    },
    reset() {
      signature = ''
    },
    stats() {
      if (!bindings.size) return
      let ready = 0
      for (const key of wanted.keys()) if (resident.has(key)) ready++
      return {
        pages: resident.size,
        capacity,
        ready,
        requested: wanted.size,
        visible: feedbackCount,
        reading: reading || deferred,
        bytes: pool.image.data.byteLength,
      }
    },
  }
}
