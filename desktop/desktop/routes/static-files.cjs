// @ts-check
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

/** @type {Record<string, string>} */
const baseTypes = {
  '.wasm': 'application/wasm', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.mp4': 'video/mp4',
  '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.srt': 'text/plain; charset=utf-8',
  '.glb': 'model/gltf-binary', '.hdr': 'image/vnd.radiance',
}

/**
 * Creates the local static/media file responder with Range, ETag/304, and safe download headers.
 * @param {Record<string, string>} extraTypes
 * @param {(message: string, status?: number) => Error} failure
 */
function createStaticFileServer(extraTypes, failure) {
  /** @type {Record<string, string>} */
  const types = { ...baseTypes, ...extraTypes }
  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} filename
   * @param {string} [downloadFilename]
   */
  async function serveFile(req, res, filename, downloadFilename = '') {
    let stat
    try { stat = await fsp.stat(filename); if (!stat.isFile()) throw new Error() } catch { throw failure('文件不存在', 404) }
    res.setHeader('Content-Type', types[path.extname(filename)] || 'application/octet-stream')
    res.setHeader('Accept-Ranges', 'bytes')
    const cacheable = !downloadFilename && res.getHeader('Cache-Control') !== 'no-store'
    if (cacheable) {
      const etag = `W/"${stat.size}-${Math.trunc(stat.mtimeMs)}"`
      res.setHeader('ETag', etag)
      res.setHeader('Last-Modified', stat.mtime.toUTCString())
      if (!req.headers.range && req.headers['if-none-match'] === etag) {
        res.writeHead(304)
        return res.end()
      }
    }
    if (downloadFilename) {
      const ext = path.extname(filename)
      const safeName = String(downloadFilename).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 150)
      if (safeName) {
        const finalName = ext && !safeName.toLowerCase().endsWith(ext.toLowerCase()) ? `${safeName}${ext}` : safeName
        res.setHeader('Content-Disposition', `attachment; filename="export${ext}"; filename*=UTF-8''${encodeURIComponent(finalName)}`)
      }
    }
    let start = 0
    let end = stat.size - 1
    let status = 200
    if (req.headers.range) {
      const match = req.headers.range.match(/^bytes=(\d+)-(\d*)$/)
      if (!match) throw failure('不支持此文件范围', 416)
      start = Number(match[1])
      end = match[2] ? Math.min(Number(match[2]), end) : end
      if (start > end || start >= stat.size) throw failure('文件范围无效', 416)
      status = 206
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`)
    }
    res.writeHead(status, { 'Content-Length': Math.max(0, end - start + 1) })
    if (req.method === 'HEAD') return res.end()
    fs.createReadStream(filename, { start, end }).on('error', () => res.destroy()).pipe(res)
  }
  return { serveFile, types }
}

module.exports = { createStaticFileServer }
