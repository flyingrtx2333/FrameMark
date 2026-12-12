import * as T from 'three'
import { districts, ground, primitive, waveWeights, weatherPosition } from '../../desktop/stage/world.mjs'
import { terrain } from '../../desktop/stage/timeline.mjs'

// A height field has a fixed horizontal triangulation. Its area-weighted
// normals have a constant Y component, so X/Y and Z/Y add linearly with the
// waves. Keep those slopes and the displacements on the GPU. Three also uses
// the same position morphs for ray picking.
function waveTargets(geo, offsets) {
  const position = geo.attributes.position
  const normals = []
  const heights = []
  let bound = 0
  for (const wave of offsets) {
    const delta = new T.BufferAttribute(new Float32Array(position.count * 3), 3)
    let peak = 0
    for (let i = 0; i < position.count; i++) {
      delta.setY(i, wave[i])
      position.setY(i, wave[i])
      peak = Math.max(peak, Math.abs(wave[i]))
    }
    bound += peak
    geo.computeVertexNormals()
    const slope = geo.attributes.normal.clone()
    for (let i = 0; i < position.count; i++) {
      const y = slope.getY(i)
      slope.setXYZ(i, slope.getX(i) / y, 0, slope.getZ(i) / y)
    }
    normals.push(slope)
    heights.push(delta)
  }
  for (let i = 0; i < position.count; i++) {
    position.setY(i, 0)
    geo.attributes.normal.setXYZ(i, 0, 1, 0)
  }
  geo.computeBoundingBox()
  geo.boundingBox.min.y = -bound
  geo.boundingBox.max.y = bound
  geo.boundingSphere = geo.boundingBox.getBoundingSphere(new T.Sphere())
  geo.morphTargetsRelative = true
  geo.morphAttributes.position = heights
  geo.morphAttributes.normal = normals
}

export function buildField(node, material, own, fog, source, pages) {
  const root = new T.Group(),
    layers = []
  let water
  if (!['rain', 'snow'].includes(node.kind)) {
    const { positions, indices, offsets } = node.kind === 'terrain' && node.relief == null ? terrain() : ground(node)
    const geo = new T.BufferGeometry()
    const span = node.extent || 1
    geo.setAttribute('position', new T.Float32BufferAttribute(positions.flat(), 3))
    geo.setAttribute(
      'uv',
      new T.Float32BufferAttribute(
        positions.flatMap(([x, , z]) => [x / span + 0.5, z / span + 0.5]),
        2,
      ),
    )
    geo.setIndex(indices.flat())
    if (offsets?.length) waveTargets(geo, offsets)
    else geo.computeVertexNormals()
    own.push(geo)
    const mesh = new T.Mesh(geo, material)
    if (offsets?.length) water = mesh
    mesh.receiveShadow = true
    mesh.castShadow = node.kind !== 'water'
    root.add(mesh)
  }
  const dummy = new T.Object3D()
  for (const batch of districts(node)) {
    if (batch.shape === 'asset') {
      if (!source) continue
      const bounds = new T.Box3().setFromObject(source)
      const center = bounds.getCenter(new T.Vector3())
      const height = Math.max(0.0001, bounds.max.y - bounds.min.y)
      const base = new T.Matrix4().makeTranslation(-center.x, -bounds.min.y, -center.z)
      source.traverseVisible((part) => {
        if (!part.isMesh || part.isSkinnedMesh) return
        const g = part.geometry
        const local = base.clone().multiply(part.matrixWorld)
        function placement([x, y, z, h, yaw]) {
          dummy.position.set(x, y, z)
          dummy.scale.setScalar(h / height)
          dummy.rotation.y = yaw
          dummy.updateMatrix()
          return dummy.matrix.multiply(local)
        }
        part.material.onBeforeCompile = fog
        if (
          !part.material.transparent &&
          !Array.isArray(part.material) &&
          !part.morphTargetInfluences &&
          (g.index?.count ?? g.attributes.position.count) <= 12000
        ) {
          pages.populate(root, own, g, part.material, batch.instances, node.extent, placement)
          return
        }
        const mesh = new T.BatchedMesh(
          batch.instances.length,
          g.attributes.position.count,
          g.index?.count || 0,
          part.material,
        )
        mesh.frustumCulled = false
        mesh.castShadow = mesh.receiveShadow = true
        const id = mesh.addGeometry(g)
        for (const item of batch.instances) mesh.setMatrixAt(mesh.addInstance(id), placement(item))
        root.add(mesh)
        own.push(mesh)
      })
      continue
    }
    const geo = primitive[batch.shape]()
    const mat =
      batch.layer != null
        ? material
        : new T.MeshStandardMaterial({
            color: batch.color,
            roughness: batch.rough ?? 0.74,
            metalness: batch.metal || 0,
            emissive: batch.color,
            emissiveIntensity: batch.glow || 0,
            flatShading: true,
          })
    mat.onBeforeCompile = fog
    function placement([x, y, z, w, h, d, yaw]) {
      dummy.position.set(x, y, z)
      dummy.scale.set(w, h, d)
      dummy.rotation.y = yaw
      dummy.updateMatrix()
      return dummy.matrix
    }
    if (batch.layer == null) {
      own.push(geo, mat)
      pages.populate(root, own, geo, mat, batch.instances, node.extent, placement)
    } else {
      const mesh = new T.InstancedMesh(geo, mat, batch.instances.length)
      for (const [i, item] of batch.instances.entries()) mesh.setMatrixAt(i, placement(item))
      layers.push([mesh, batch.layer])
      own.push(geo, mesh)
      root.add(mesh)
    }
  }
  function animate(n, f) {
    for (const [mesh, layer] of layers) mesh.position.fromArray(weatherPosition(n, f, layer))
    if (water) water.morphTargetInfluences = waveWeights(n, f)
  }
  return { root, animate: water || layers.length ? animate : null }
}
