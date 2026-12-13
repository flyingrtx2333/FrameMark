import * as T from 'three'

// 8 float4 per triangle, in the same order as native/stage/scene.hpp.
// Walk authored roots, not renderer batches: include off-screen casters once.
export function traceGeometry(roots, proxy, include, limit = 120000) {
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

export function traceHeader(shot, camera, { w, h, spp, offset = 0, origin, step }) {
  const data = new Float32Array(32)
  data.set([origin ? 0 : 1, w, h, spp, 0, 0, offset, shot.ambient])
  new T.Color(shot.sky).multiplyScalar(2 ** (shot.skyEV || 0)).toArray(data, 24)
  if (origin) {
    origin.toArray(data, 8)
    data[11] = step
  } else {
    camera.getWorldPosition(new T.Vector3()).toArray(data, 8)
    const factors = [1 / camera.projectionMatrix.elements[0], 1 / camera.projectionMatrix.elements[5], -1]
    for (let i = 0; i < 3; i++)
      new T.Vector3()
        .setFromMatrixColumn(camera.matrixWorld, i)
        .normalize()
        .multiplyScalar(factors[i])
        .toArray(data, 12 + i * 4)
  }
  return data
}
