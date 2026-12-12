import { Box3, InstancedMesh, Sphere } from 'three'

// Preserve the authored transforms and materials. Only a cell intersecting
// the current view uploads its instance buffer. Three asks again with the
// light, mirror and editor frusta, so off-camera casters remain available.
export function instancePages() {
  const resident = new Map()
  const world = new Box3()
  let frame = 0,
    used = 0,
    total = 0

  function intersects(frustum) {
    if (!frustum.intersectsBox(world.copy(this.boundingBox).applyMatrix4(this.matrixWorld))) return false
    if (resident.get(this) !== frame) {
      resident.set(this, frame)
      used++
    }
    return true
  }
  function forget(event) {
    resident.delete(event.target)
  }

  function populate(root, own, geometry, material, instances, extent, matrixFor) {
    const triangles = (geometry.index?.count ?? geometry.attributes.position.count) / 3
    // Very small batches don't justify more submissions. Dense assets get
    // smaller cells than the procedural boxes, cones and trunks.
    const capacity = Math.max(8, Math.min(384, Math.floor(12000 / triangles)))
    const side = Math.min(16, Math.ceil(Math.sqrt(instances.length / capacity)))
    const cells = new Map()
    const coordinate = (x) => Math.max(0, Math.min(side - 1, Math.floor((x / extent + 0.5) * side)))
    for (const placement of instances) {
      const key = coordinate(placement[0]) + side * coordinate(placement[2])
      if (!cells.has(key)) cells.set(key, [])
      cells.get(key).push(placement)
    }
    const added = cells.size
    total += added
    own.push({
      dispose() {
        total -= added
      },
    })
    for (const cell of cells.values()) {
      const mesh = new InstancedMesh(geometry, material, cell.length)
      for (let i = 0; i < cell.length; i++) mesh.setMatrixAt(i, matrixFor(cell[i]))
      mesh.castShadow = mesh.receiveShadow = true
      mesh.computeBoundingBox()
      mesh.boundingSphere = mesh.boundingBox.getBoundingSphere(new Sphere())
      mesh.intersectsFrustum = intersects
      mesh.addEventListener('dispose', forget)
      root.add(mesh)
      own.push(mesh)
    }
  }

  // Don't churn buffers on small camera movements or alternating cuts.
  // InstancedMesh.dispose releases its matrix buffer, not the shared geometry.
  function advance() {
    frame++
    used = 0
    if (frame % 30 === 0) for (const [mesh, last] of resident) if (frame - last >= 90) mesh.dispose()
  }
  return { populate, advance, stats: () => ({ used, total }) }
}
