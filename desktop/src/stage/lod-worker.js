import { MeshoptSimplifier as meshopt } from 'three/addons/libs/meshopt_simplifier.module.js'

// Only index buffers and positions enter the worker. The source model and
// all material attributes stay on the renderer thread.
self.onmessage = async ({ data: { id, index, positions } }) => {
  try {
    await meshopt.ready
    const target = Math.floor((index.length * 0.12) / 3) * 3
    const [indices, error] = meshopt.simplify(index, positions, 3, target, 0.003, ['LockBorder'])
    if (indices.length && indices.length <= index.length / 3) {
      const [remap, count] = meshopt.compactMesh(indices)
      if (count <= positions.length / 9) {
        const deviation = error * meshopt.getScale(positions, 3)
        self.postMessage({ id, indices, remap, count, deviation }, [indices.buffer, remap.buffer])
        return
      }
    }
  } catch {
    // Unsupported meshes retain full detail.
  }
  self.postMessage({ id })
}
