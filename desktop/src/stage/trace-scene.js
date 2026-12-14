import * as T from 'three'
import { rayMaterials } from './ray-materials.js'

// 8 float4 per triangle, in the same order as native/stage/scene.hpp.
// Walk authored roots, not renderer batches: include off-screen casters once.
function surfaces(roots, proxy, include, watch) {
  const parts = []
  let triangles = 0
  for (const root of roots)
    root.traverseVisible((mesh) => {
      if (!mesh.isMesh || (include && !include(mesh))) return
      const geo = proxy?.(mesh) || mesh.geometry
      const count = geo.index?.count ?? geo.attributes.position?.count
      if (!count) return
      // Field batches contain one source geometry and no deleted slots.
      const instances = mesh.isBatchedMesh ? mesh.instanceCount : mesh.isInstancedMesh ? mesh.count : 1
      const add = (material, start, end) => {
        if (watch && material?.isMeshStandardMaterial) watch.set(material, material.opacity >= 0.99)
        if (
          !material?.isMeshStandardMaterial ||
          !material.visible ||
          material.opacity < 0.99 ||
          material.transmission > 0
        )
          return
        const first = Math.max(start, geo.drawRange.start)
        const last = Math.min(count, end, geo.drawRange.start + geo.drawRange.count)
        const faces = Math.floor((last - first) / 3)
        if (faces <= 0 || !instances) return
        triangles += instances * faces
        parts.push({ mesh, geo, material, first, faces, instances })
      }
      if (Array.isArray(mesh.material)) {
        for (const group of geo.groups) add(mesh.material[group.materialIndex], group.start, group.start + group.count)
      } else add(mesh.material, 0, count)
    })
  return { parts, triangles }
}

export function traceGeometry(roots, proxy, include, limit = 120000) {
  const { parts, triangles } = surfaces(roots, proxy, include)
  if (triangles > limit) throw Error('原生光照超出 12 万面上限')
  const data = new Float32Array(triangles * 32)
  const points = [new T.Vector3(), new T.Vector3(), new T.Vector3()]
  const normal = new T.Vector3(),
    transform = new T.Matrix4(),
    normals = new T.Matrix3()
  let at = 0
  for (const { mesh, geo, material, first, faces, instances } of parts) {
    const deformed = mesh.isSkinnedMesh || mesh.morphTargetInfluences?.length
    if (mesh.isSkinnedMesh) mesh.skeleton.update()
    const smooth = !deformed && !material.flatShading && geo.attributes.normal
    const finish = [
      ...material.color.toArray(),
      material.metalness,
      ...material.emissive.clone().multiplyScalar(material.emissiveIntensity).toArray(),
      material.roughness,
    ]
    for (let k = 0; k < instances; k++) {
      if (mesh.isInstancedMesh || mesh.isBatchedMesh) {
        mesh.getMatrixAt(k, transform)
        transform.premultiply(mesh.matrixWorld)
      } else transform.copy(mesh.matrixWorld)
      normals.getNormalMatrix(transform)
      for (let i = first; i < first + faces * 3; i += 3) {
        for (let j = 0; j < 3; j++) {
          const index = geo.index ? geo.index.getX(i + j) : i + j
          const p = points[j]
          if (deformed) mesh.getVertexPosition(index, p)
          else p.fromBufferAttribute(geo.attributes.position, index)
          p.applyMatrix4(transform).toArray(data, at + j * 4)
          if (smooth)
            normal
              .fromBufferAttribute(smooth, index)
              .applyNormalMatrix(normals)
              .toArray(data, at + 12 + j * 4)
        }
        if (!smooth) {
          T.Triangle.getNormal(...points, normal)
          for (let j = 0; j < 3; j++) normal.toArray(data, at + 12 + j * 4)
        }
        data.set(finish, at + 24)
        at += 32
      }
    }
  }
  return data
}

function lightLimit(budget) {
  return budget === 'light-tree' || budget === 'restir-gi' ? 1024 : budget === 'restir' ? 128 : 24
}

export function traceLights(roots, { budget } = {}) {
  const limit = lightLimit(budget)
  const lights = []
  for (const root of roots)
    root.traverseVisible((o) => {
      if (!o.isLight || !(o.isDirectionalLight || o.isPointLight || o.isSpotLight || o.isRectAreaLight)) return
      const p = o.getWorldPosition(new T.Vector3())
      const aim = o.target
        ? o.target.getWorldPosition(new T.Vector3()).sub(p).normalize()
        : new T.Vector3(0, 0, -1).transformDirection(o.matrixWorld)
      if (o.isDirectionalLight) p.copy(aim).negate()
      const type = o.isDirectionalLight ? 0 : o.isPointLight ? 1 : o.isSpotLight ? 2 : 3
      const area = o.isRectAreaLight ? o.width * o.height : 0
      const color = o.color.clone().multiplyScalar(o.intensity * (area || 1))
      lights.push(
        ...p.toArray(),
        type,
        ...color.toArray(),
        Math.sqrt(area / Math.PI),
        ...aim.toArray(),
        Math.cos(o.angle || 0),
      )
    })
  if (lights.length > limit * 12) throw Error(`原生光照超出 ${limit} 盏灯上限`)
  return new Float32Array(lights)
}

export function traceHeader(shot, camera, { w, h, spp, offset = 0, origin, step, live, autoBounces = 2 }, optics) {
  const data = new Float32Array(32)
  data.set([origin ? 0 : live ? 2 : 1, w, h, spp, 0, 0, offset, shot.ambient])
  new T.Color(shot.sky).multiplyScalar(2 ** (shot.skyEV || 0)).toArray(data, 24)
  data[15] = T.MathUtils.degToRad(shot.skyYaw || 0)
  data[19] = 2 ** (shot.skyEV || 0)
  data[23] = origin ? 0 : 2 / (camera.projectionMatrix.elements[5] * h)
  data[27] = 1 + (shot.rayBounces ?? autoBounces)
  if (origin) {
    origin.toArray(data, 8)
    data[11] = step
  } else {
    camera.getWorldPosition(new T.Vector3()).toArray(data, 8)
    // The axes span the plane at the authored focus distance. The unused
    // camera step holds the entrance-pupil radius in metres.
    const focus = optics?.aperture > 0 && optics.focus > 0 ? optics.focus : 1
    if (optics?.aperture > 0 && optics.focus > 0) data[11] = optics.lens / (2000 * optics.aperture)
    const factors = [1 / camera.projectionMatrix.elements[0], 1 / camera.projectionMatrix.elements[5], -1]
    for (let i = 0; i < 3; i++)
      new T.Vector3()
        .setFromMatrixColumn(camera.matrixWorld, i)
        .normalize()
        .multiplyScalar(factors[i] * focus)
        .toArray(data, 12 + i * 4)
  }
  return data
}

// Share indexed object-space buffers between all placements of a rigid mesh.
// A skin or morph can have a different pose per actor, so each owns a BLAS.
export function indexedGeometry(roots, source, options) {
  const opacity = new Map()
  const { parts, triangles } = surfaces(roots, source, null, opacity)
  if (!triangles) throw Error('原生光照需要不透明表面')
  const unique = new Map()
  let draws = 0,
    faces = 0
  for (const part of parts) {
    const { mesh, geo, first, instances } = part
    const deform = !!(mesh.isSkinnedMesh || mesh.morphTargetInfluences?.length)
    const key = [geo.id, first, part.faces, deform ? mesh.id : 0].join('/')
    draws += instances
    if (!unique.has(key)) {
      const vertices = geo.attributes.position.count
      faces += part.faces
      unique.set(key, { mesh, geo, vertices, first, deform, faces: part.faces, flat: deform || !geo.attributes.normal })
    }
    part.entry = unique.get(key)
    // Full-resolution streamed pages can be released after packing.
    part.geo = null
  }
  const entries = [...unique.values()].sort((a, b) => Number(b.deform) - Number(a.deform))
  const moving = entries.filter((m) => m.deform).length
  const table = draws * 36
  let words = table + entries.length * 4
  let prefix = words
  for (const [id, m] of entries.entries()) {
    m.id = id
    m.start = words
    m.indices = m.start + m.vertices * 8
    words = m.indices + 4 * Math.ceil((m.faces * 3) / 4)
    if (m.deform) prefix = words
  }
  const lightSlots = lightLimit(options?.budget)
  if (faces > 4000000 || draws > 65536 || entries.length > 4096 || words * 4 + 128 + lightSlots * 48 > 160 * 1024 * 1024)
    throw Object.assign(Error('场景超出硬件光追预算'), { code: 'RT_BUDGET' })
  const atlas = rayMaterials(parts, entries, options, words, (160 * 1024 * 1024) / 4 - words - 32 - lightSlots * 12)
  const data = atlas?.packet ?? new Float32Array(words)
  const indices = new Uint32Array(data.buffer)
  const point = new T.Vector3(),
    world = new T.Matrix4(),
    normal = new T.Matrix3()

  function positions(m) {
    if (m.mesh.isSkinnedMesh) m.mesh.skeleton.update()
    const { position, normal, uv } = m.geo.attributes
    for (let i = 0; i < m.vertices; i++) {
      const at = m.start + i * 8
      if (m.deform) m.mesh.getVertexPosition(i, point)
      else point.fromBufferAttribute(position, i)
      point.toArray(data, at)
      if (uv) {
        data[at + 3] = uv.getX(i)
        data[at + 7] = uv.getY(i)
      }
      if (!m.deform && normal)
        point
          .fromBufferAttribute(normal, i)
          .normalize()
          .toArray(data, at + 4)
    }
  }
  for (const m of entries) {
    data.set([m.vertices, m.faces], table + m.id * 4)
    if (!m.deform) positions(m)
    const index = m.geo.index
    for (let j = 0; j < m.faces * 3; j++) indices[m.indices + j] = index ? index.getX(m.first + j) : m.first + j
    if (!m.deform) m.geo = null
  }
  function placement() {
    for (let i = 0; i < moving; i++) positions(entries[i])
    let at = 0
    for (const { mesh, material, entry, instances } of parts) {
      for (let k = 0; k < instances; k++) {
        if (mesh.isInstancedMesh || mesh.isBatchedMesh) {
          mesh.getMatrixAt(k, world)
          world.premultiply(mesh.matrixWorld)
        } else world.copy(mesh.matrixWorld)
        const a = world.elements,
          b = normal.getNormalMatrix(world).elements
        for (let row = 0; row < 3; row++) {
          const i = at + row * 4
          data[i] = a[row]
          data[i + 1] = a[row + 4]
          data[i + 2] = a[row + 8]
          data[i + 3] = a[row + 12]
          data[i + 12] = b[row]
          data[i + 13] = b[row + 3]
          data[i + 14] = b[row + 6]
        }
        material.color.toArray(data, at + 24)
        data[at + 27] = material.metalness
        material.emissive.toArray(data, at + 28)
        for (let j = 28; j < 31; j++) data[at + j] *= material.emissiveIntensity
        data[at + 31] = material.roughness
        data[at + 32] = entry.id
        data[at + 33] = Number(material.flatShading || entry.flat)
        data[at + 34] = atlas?.id(material) || 0
        data[at + 35] = entry.secondary || 0
        at += 36
      }
    }
  }
  return {
    triangles,
    unique: faces,
    maps: atlas?.count || 0,
    environment: !!atlas?.env,
    draws,
    valid() {
      for (const [material, visible] of opacity) if (material.opacity >= 0.99 !== visible) return false
      return true
    },
    packet(header, partial = false) {
      placement()
      header[4] = faces
      header.set([entries.length, draws, moving, partial ? 3 : 2], 28)
      return partial ? data.subarray(0, prefix) : data
    },
  }
}
