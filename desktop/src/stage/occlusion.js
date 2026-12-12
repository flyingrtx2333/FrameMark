import * as T from 'three'

// Test padded world-space bounds against the actual camera depth buffer.
// Never wait for a query. Only the same camera and unchanged scene may reuse
// a negative result. Shadow maps and reflection cameras keep the preview.
export function occlusionQueries(renderer, invalidate) {
  const gl = renderer.getContext()
  const projection = new T.Matrix4(),
    last = new T.Matrix4(),
    clip = new T.Frustum()
  const pending = new Map(),
    hidden = new Set(),
    seen = new Set()
  const probes = new T.Scene(),
    shape = new T.BoxGeometry()
  const material = new T.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: T.DoubleSide })
  let camera,
    count = 0,
    stable = false,
    lastStamp = -1,
    tested = 0
  function reset() {
    for (const query of pending.values()) gl.deleteQuery(query)
    pending.clear()
    hidden.clear()
    seen.clear()
    camera = null
    count = tested = 0
    stable = false
  }
  function begin(views, stamp) {
    const cam = views.length === 1 && views[0][0]
    if (!cam || !gl.createQuery || gl.isContextLost()) {
      if (camera) reset()
      return
    }
    projection.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
    if (camera !== cam || !last.equals(projection) || lastStamp !== stamp) {
      const first = !camera
      reset()
      stable = first
      camera = cam
      last.copy(projection)
      clip.setFromProjectionMatrix(projection)
      lastStamp = stamp
      return
    }
    stable = true
    count = 0
    for (const [part, q] of pending) {
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) continue
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT)) hidden.add(part)
      gl.deleteQuery(q)
      pending.delete(part)
    }
    if (pending.size) invalidate()
  }
  function test(part, box) {
    if (!stable || seen.has(part) || count >= 48 || pending.size >= 48) return
    // A clipped box can have only a back face behind the real surface.
    if (box.intersectsPlane(clip.planes[5])) return
    seen.add(part)
    let mesh = probes.children[count++]
    if (!mesh) {
      mesh = new T.Mesh(shape, material)
      mesh.frustumCulled = false
      mesh.onBeforeRender = () => gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, mesh.query)
      mesh.onAfterRender = () => gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE)
      probes.add(mesh)
    }
    box.getCenter(mesh.position)
    box.getSize(mesh.scale).multiplyScalar(1.02).addScalar(0.001)
    mesh.query = gl.createQuery()
    if (!mesh.query) {
      count--
      return
    }
    pending.set(part, mesh.query)
  }
  function submit(cam) {
    if (!count || camera !== cam) return
    probes.children.forEach((mesh, i) => (mesh.visible = i < count))
    renderer.render(probes, cam)
    tested += count
    count = 0
    invalidate()
  }
  return {
    begin,
    test,
    submit,
    reset,
    waiting: (part) => pending.has(part),
    hidden: (part) => hidden.has(part),
    get tested() {
      return tested
    },
    get pending() {
      return pending.size
    },
    get culled() {
      return hidden.size
    },
    dispose() {
      reset()
      shape.dispose()
      material.dispose()
      probes.clear()
    },
  }
}
