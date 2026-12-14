const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { promisify } = require('node:util')
const exec = promisify(require('node:child_process').execFile)
const { cacheKey, fileStamp } = require('./film-export-cache.cjs')

function previewProxies(directory, ffmpeg, closing, scheduler, onWrite) {
  const folder = path.join(directory, 'thumbnails')
  const pending = new Map()
  const filename = key => path.join(folder, 'proxy-' + key + '.mp4')
  async function prepare(input, key, signal) {
    signal.throwIfAborted()
    if (closing()) return null
    const target = filename(key)
    const { probeMedia } = require('./film.cjs')
    const source = await probeMedia(ffmpeg, input)
    signal.throwIfAborted()
    if (Math.min(source.width,source.height) <= 720) return null
    await fs.mkdir(folder, {recursive:true})
    const space = await fs.statfs(folder)
    if (space.bavail * space.bsize < 2 * 1024 ** 3) throw Error('磁盘空间不足')
    const temp = target + '.' + randomUUID() + '.mp4'
    const scale = source.width >= source.height ? '-2:720' : '720:-2'
    const encoder = process.platform === 'darwin'
      ? ['-c:v','h264_videotoolbox','-allow_sw','0','-b:v','3500k']
      : ['-c:v','libx264','-threads','2','-preset','veryfast','-crf','22']
    try {
      await exec(ffmpeg, ['-nostdin','-v','error','-i',input,'-map','0:v:0','-map','0:a:0?',
        '-vf','scale='+scale+':flags=bilinear','-fps_mode','passthrough','-pix_fmt','yuv420p',...encoder,
        '-c:a','aac','-b:a','160k','-movflags','+faststart',temp], {signal,windowsHide:true,timeout:180000})
      signal.throwIfAborted()
      const proxy = await probeMedia(ffmpeg,temp)
      if (!proxy.width || proxy.hasAudio !== source.hasAudio || Math.abs(proxy.duration-source.duration) > .08 ||
          Math.abs(proxy.fps-source.fps) > .05 || cacheKey('preview-v1',await fileStamp(input)) !== key) return null
      signal.throwIfAborted()
      await fs.rename(temp,target)
      onWrite()
      return key
    } finally {
      await fs.rm(temp,{force:true})
    }
  }
  return {
    filename,
    close() {
      for (const task of pending.values()) task.controller.abort()
    },
    async get(input, signal) {
      const key = cacheKey('preview-v1',await fileStamp(input))
      signal?.throwIfAborted()
      const target = filename(key)
      const cached = await fs.lstat(target).catch(() => null)
      if (cached?.isFile() && cached.size && cached.nlink === 1) {
        const now = new Date()
        if (now - cached.mtimeMs > 3600000) await fs.utimes(target,now,now).catch(() => {})
        return key
      }
      signal?.throwIfAborted()
      let task = pending.get(key)
      if (!task || task.controller.signal.aborted) {
        const controller = new AbortController()
        task = {controller, readers:0}
        pending.set(key,task)
        task.result = scheduler.schedule('proxy', () => prepare(input,key,controller.signal),controller.signal)
          .finally(() => { if (pending.get(key) === task) pending.delete(key) })
      }
      task.readers++
      const release = () => {
        if (--task.readers === 0) task.controller.abort()
      }
      signal?.addEventListener('abort',release,{once:true})
      try { return await task.result }
      finally {
        signal?.removeEventListener('abort',release)
        if (!signal?.aborted) task.readers--
      }
    },
  }
}
module.exports = { previewProxies }
