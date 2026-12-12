import * as T from 'three'

function proxy(geometry, { indices, remap, count }) {
  const g = new T.BufferGeometry()
  g.setIndex(new T.BufferAttribute(indices, 1))
  for (const [key, attr] of Object.entries(geometry.attributes)) {
    const array = new attr.array.constructor(count * attr.itemSize)
    const out = new T.BufferAttribute(array, attr.itemSize, attr.normalized)
    for (let i = 0; i < remap.length; i++) if (remap[i] < count) out.copyAt(remap[i], attr, i)
    g.setAttribute(key, out)
  }
  return g
}

// Far, repeated static meshes can exchange the geometry ID on their
// existing batch. The original meshes are always used for ray picking.
export function detailLevels(invalidate) {
  let worker
  const cache = new WeakMap()
  const pending = new Map()
  const eye = new T.Vector3(),
    center = new T.Vector3()
  function prepare(geometry) {
    if (cache.has(geometry)) return cache.get(geometry)
    const { index, attributes } = geometry
    const p = attributes.position
    if (
      !index ||
      index.count < 60000 ||
      index.count > 6000000 ||
      !(p.array instanceof Float32Array) ||
      p.itemSize !== 3 ||
      Object.values(attributes).some((a) => a.isInterleavedBufferAttribute || a.isFloat16BufferAttribute)
    )
      return
    if (!worker) {
      worker = new Worker(new URL('./lod-worker.js', import.meta.url), { type: 'module' })
      worker.onmessage = ({ data }) => {
        const entry = pending.get(data.id)
        pending.delete(data.id)
        if (entry && data.indices) {
          entry.result = data
          invalidate()
        }
      }
      worker.onerror = () => pending.clear()
    }
    if (!geometry.boundingSphere) geometry.computeBoundingSphere()
    const entry = { geometry }
    cache.set(geometry, entry)
    pending.set(geometry.uuid, entry)
    const indices = index.array.slice(),
      positions = p.array.slice()
    worker.postMessage({ id: geometry.uuid, index: indices, positions }, [indices.buffer, positions.buffer])
    return entry
  }
  function update(batch, views, quality) {
    const { detail, instanced, parts } = batch
    if (!detail?.result) return false
    if (batch.proxyId == null) {
      if (quality === 'high') return false
      batch.proxyId = instanced.addGeometry(proxy(detail.geometry, detail.result))
    }
    const sphere = detail.geometry.boundingSphere
    const tolerance = quality === 'draft' ? 4 : 1
    let changed = false
    for (let i = 0; i < parts.length; i++) {
      if (!instanced.getVisibleAt(i)) continue
      const matrix = parts[i].matrixWorld
      const scale = matrix.getMaxScaleOnAxis()
      center.copy(sphere.center).applyMatrix4(matrix)
      const old = instanced.getGeometryIdAt(i)
      // Use the most demanding view and hysteresis to avoid rapid switching.
      const limit = tolerance * (old === batch.proxyId ? 1.2 : 0.85)
      const distant =
        quality !== 'high' &&
        views.every(([camera, height]) => {
          const distance = center.distanceTo(eye.setFromMatrixPosition(camera.matrixWorld))
          const depth = camera.isOrthographicCamera ? 1 : distance - sphere.radius * scale
          const projection = height * camera.projectionMatrix.elements[5] * 0.5
          return depth > 0 && detail.result.deviation * scale * projection < limit * depth
        })
      const next = distant ? batch.proxyId : 0
      if (old !== next) {
        instanced.setGeometryIdAt(i, next)
        changed = true
      }
    }
    return changed
  }
  return {
    prepare,
    update,
    dispose() {
      worker?.terminate()
      pending.clear()
    },
  }
}
