// An actual interleaved GLB. Generate it outside the workspace so the
// benchmark can exercise the same upload, preparation and fetch paths as the editor.
const { binary } = require('../desktop/stage/glb.cjs')

function ridge(steps = 2304) {
  const width = steps + 1
  const count = width ** 2
  const triangles = 2 * steps ** 2
  const bytes = Buffer.alloc(count * 32 + triangles * 12)
  const data = new Float32Array(bytes.buffer, bytes.byteOffset, count * 8)
  const index = new Uint32Array(bytes.buffer, bytes.byteOffset + data.byteLength)
  let cursor = 0,
    low = Infinity,
    high = -Infinity
  for (let j = 0; j < width; j++) {
    for (let i = 0; i < width; i++) {
      const k = j * width + i,
        x = 96 * (i / steps - 0.5),
        z = 96 * (j / steps - 0.5)
      const phase = 0.42 * x + 0.23 * z + 1.5 * Math.sin(0.24 * z)
      const y = 3 * Math.sin(0.15 * x) * Math.cos(0.13 * z) + 0.65 * Math.cos(phase) + 0.037 * Math.sin(3 * x + z)
      const nx = -0.45 * Math.cos(0.15 * x) * Math.cos(0.13 * z) + 0.273 * Math.sin(phase) - 0.111 * Math.cos(3 * x + z)
      const nz =
        0.39 * Math.sin(0.15 * x) * Math.sin(0.13 * z) +
        0.65 * (0.23 + 0.36 * Math.cos(0.24 * z)) * Math.sin(phase) -
        0.037 * Math.cos(3 * x + z)
      const scale = 1 / Math.hypot(nx, 1, nz)
      data.set([x, y, z, nx * scale, scale, nz * scale, i / steps, j / steps], k * 8)
      low = Math.min(low, data[k * 8 + 1])
      high = Math.max(high, data[k * 8 + 1])
      if (i && j) {
        index.set([k - width - 1, k - 1, k - width, k - width, k - 1, k], cursor)
        cursor += 6
      }
    }
  }
  return binary(
    {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
      materials: [
        {
          name: '砂岩',
          pbrMetallicRoughness: { baseColorFactor: [0.65, 0.41, 0.22, 1], metallicFactor: 0, roughnessFactor: 0.7 },
        },
      ],
      buffers: [{ byteLength: bytes.length }],
      bufferViews: [
        { buffer: 0, byteLength: data.byteLength, byteStride: 32 },
        { buffer: 0, byteOffset: data.byteLength, byteLength: index.byteLength },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, type: 'VEC3', count, min: [-48, low, -48], max: [48, high, 48] },
        { bufferView: 0, byteOffset: 12, componentType: 5126, type: 'VEC3', count },
        { bufferView: 0, byteOffset: 24, componentType: 5126, type: 'VEC2', count },
        { bufferView: 1, componentType: 5125, type: 'SCALAR', count: index.length },
      ],
    },
    bytes,
  )
}
module.exports = { ridge }

async function prepare(temp, serverOnly = false) {
  const fs = require('node:fs')
  const path = require('node:path')
  const { startServer } = require('../desktop/server.cjs')
  const site = path.join(temp, 'site')
  fs.mkdirSync(site)
  for (const name of ['index.html', 'workload.js']) fs.copyFileSync(path.join(temp, name), path.join(site, name))
  if (fs.existsSync(path.join(temp, 'assets')))
    fs.cpSync(path.join(temp, 'assets'), path.join(site, 'assets'), { recursive: true })
  const service = await startServer({ directory: path.join(temp, 'workspace'), staticDirectory: site })
  if (serverOnly) return service
  async function post(url, body) {
    const response = await fetch(service.origin + '/api/story/' + url, { method: 'POST', body })
    if (!response.ok) throw Error(await response.text())
    return response.json()
  }
  const ep = await post(
    'projects',
    JSON.stringify({ title: '高模基准', aspectRatio: '16:9', stylePresetKey: 'photoreal-cg-3d' }),
  )
  const model = ridge()
  const start = performance.now()
  const asset = await post('projects/' + ep.project_id + '/assets-3d?name=ridge.glb', model)
  const uploadMs = Math.round(performance.now() - start)
  const response = await fetch(
    service.origin + '/api/story/projects/' + ep.project_id + '/assets-3d/' + asset.id + '/geometry/proxy.glb',
  )
  if (response.status !== 200) throw Error('高模缓存未生成 ' + response.status + ' ' + (await response.text()))
  const proxyBytes = (await response.arrayBuffer()).byteLength
  fs.writeFileSync(
    path.join(site, 'fixture.json'),
    JSON.stringify({ asset, uploadMs, proxyBytes, preparationMs: Math.round(performance.now() - start) - uploadMs }),
  )
  return service
}
module.exports.prepare = prepare
