const fs = require('node:fs/promises')

function parseAsset(bytes, size = bytes.length) {
  if (
    bytes.length < 20 ||
    bytes.toString('ascii', 0, 4) !== 'glTF' ||
    bytes.readUInt32LE(4) !== 2 ||
    bytes.readUInt32LE(8) !== size
  )
    throw Error('GLB 版本或长度错误')
  const end = 20 + bytes.readUInt32LE(12)
  if (end > bytes.length || bytes.toString('ascii', 16, 20) !== 'JSON') throw Error('GLB 场景数据错误')
  const doc = JSON.parse(bytes.toString('utf8', 20, end))
  if (
    !doc.nodes?.length ||
    doc.buffers?.length !== 1 ||
    doc.buffers[0].uri ||
    doc.images?.some((im) => im.uri) ||
    doc.extensionsRequired?.some((x) =>
      ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_texture_basisu'].includes(x),
    )
  )
    throw Error('请导入内嵌纹理且未压缩的 GLB')
  return [doc, bytes.subarray(end + 8)]
}
const u32 = (n) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}
function binaryHeader(doc, length) {
  const raw = Buffer.from(JSON.stringify(doc))
  const json = Buffer.concat([raw, Buffer.alloc((4 - (raw.length % 4)) % 4, 32)])
  return Buffer.concat([
    Buffer.from('glTF'),
    u32(2),
    u32(json.length + length + 28),
    u32(json.length),
    Buffer.from('JSON'),
    json,
    u32(length),
    Buffer.from('BIN\0'),
  ])
}
function binary(doc, bin) {
  return Buffer.concat([binaryHeader(doc, bin.length), bin])
}

// Import only needs the scene description. Avoid reading up to a gigabyte
// of vertex data and images into the desktop process.
async function inspect(file, size) {
  const fd = await fs.open(file)
  try {
    const header = Buffer.alloc(20)
    if ((await fd.read(header)).bytesRead !== 20) throw Error('GLB 文件不完整')
    const end = 20 + header.readUInt32LE(12)
    if (end > size) throw Error('GLB 场景描述不完整')
    const bytes = Buffer.allocUnsafe(end)
    header.copy(bytes)
    let pos = header.length
    while (pos < end) {
      const { bytesRead } = await fd.read(bytes, pos, end - pos, pos)
      if (!bytesRead) throw Error('GLB 文件不完整')
      pos += bytesRead
    }
    const [doc] = parseAsset(bytes, size)
    return doc
  } finally {
    await fd.close()
  }
}

module.exports = { inspect, parseAsset, binary, binaryHeader }
