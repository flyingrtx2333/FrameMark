const path = require('node:path')

function createUploads({ filmAudioTypes, types, failure, saveMedia }) {
  async function body(req, sheet) {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > (sheet ? 9 : 512) * 1024 * 1024) throw failure(sheet ? '分镜表不能超过 8MB' : '文件不能超过 512MB', 413)
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks)
    if (req.headers['content-type']?.startsWith('multipart/form-data')) {
      const request = new Request('http://localhost/upload', { method: 'POST', headers: { 'content-type': req.headers['content-type'] }, body: bytes })
      const form = await request.formData()
      const file = form.get('file')
      if (!file || typeof file.arrayBuffer !== 'function') throw failure('请选择文件', 422)
      const extension = path.extname(file.name).toLowerCase()
      if (sheet && !['.xls','.xlsx'].includes(extension)) throw failure('请选择 Excel 分镜表',422)
      if (!sheet && !['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm', '.json', '.txt', '.md'].includes(extension) && !Object.hasOwn(filmAudioTypes, extension)) throw failure('不支持此文件格式', 422)
      return { file, bytes: Buffer.from(await file.arrayBuffer()), extension }
    }
    if (!bytes.length) return {}
    try { return JSON.parse(bytes.toString('utf8')) } catch { throw failure('请求内容不是有效 JSON', 422) }
  }

  async function upload(data) {
    if (!data.file) throw failure('请选择素材', 422)
    const media = await saveMedia(data.bytes, data.extension, types[data.extension] || 'application/octet-stream')
    return { ...media, name: data.file.name, filename: data.file.name, asset_id: media.id }
  }
  return { body, upload }
}

module.exports = { createUploads }
