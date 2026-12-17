// @ts-check
const { execFile } = require('node:child_process')
const { stat } = require('node:fs/promises')
const { promisify } = require('node:util')
const exec = promisify(execFile)
const names = { image:'参考图', video:'参考视频', audio:'参考音频' }

/** @param {string} message */
const invalid = message => Object.assign(new Error(message), { status:422 })

// Encode only the upload copy. Try full resolution first, then bound the longer
// edge for large or unusually noisy sources. Never crop or upscale a reference.
/** @param {string} ffmpeg @param {string} file @param {number} maxBytes @param {string} label */
async function fitUploadImage(ffmpeg, file, maxBytes, label) {
  if (!ffmpeg) throw invalid(label + '超限，缺少图片压缩引擎')
  for (const [edge, quality] of [[0, 2], [3072, 4], [1920, 5]]) {
    const scale = edge ? ['-vf', `scale='min(iw,${edge})':'min(ih,${edge})':force_original_aspect_ratio=decrease:flags=lanczos`] : []
    try {
      const { stdout } = await exec(ffmpeg, [
        '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file',
        '-f', 'image2', '-pattern_type', 'none', '-threads', '1', '-i', file,
        '-frames:v', '1', ...scale, '-threads', '1', '-c:v', 'mjpeg', '-pix_fmt', 'yuvj444p',
        '-q:v', String(quality), '-f', 'image2pipe', 'pipe:1',
      ], { encoding:'buffer', maxBuffer:maxBytes, timeout:30000, windowsHide:true })
      if (!stdout.length) throw new Error()
      if (stdout.length <= maxBytes) return { extension:'.jpg', bytes:stdout }
    } catch (error) {
      if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw invalid(label + '压缩失败，请检查图片文件')
    }
  }
  throw invalid(label + '压缩后仍超过 ' + maxBytes / 1048576 + ' MiB')
}

/**
 * @param {{file:string, extension:string, read:()=>Promise<Buffer>}} asset
 * @param {'image'|'video'|'audio'} kind
 * @param {number} maxBytes
 * @param {{ffmpeg:string, directory:string, window?:{start:number, duration:number, preserveAudio:boolean}}} options
 * @param {string} [label]
 */
async function readCloudReference(asset, kind, maxBytes, { ffmpeg, directory, window }, label = names[kind]) {
  const info = await stat(asset.file).catch(error => {
    throw invalid(label + (error.code === 'ENOENT' ? '文件不存在，请重新选择' : '文件无法读取'))
  })
  if (!info.isFile() || !info.size) throw invalid(label + '文件为空或无效')
  if (window) {
    if (kind !== 'video' || !ffmpeg) throw invalid('无法裁切换人片段')
    const probe = await require('./film.cjs').probeMedia(ffmpeg, asset.file)
    if (!probe.width || window.start + window.duration > probe.duration) throw invalid('换人时段超出源视频')
    if (window.preserveAudio && !probe.hasAudio) throw invalid('视频没有音轨，请关闭保留原声')
  }
  if (!window && info.size > maxBytes) {
    if (kind === 'image') return fitUploadImage(ffmpeg, asset.file, maxBytes, label)
    throw invalid(label + '超过 ' + maxBytes / 1048576 + ' MiB')
  }
  if (kind === 'video' && ffmpeg) {
    const bytes = await require('./film.cjs').referenceVideo({ filename:asset.file, directory, ffmpeg, cloud:true, start:window?.start, duration:window?.duration, mute:window?.preserveAudio === false })
    if (bytes.length > maxBytes) throw invalid(label + '处理后超过 ' + maxBytes / 1048576 + ' MiB')
    return { extension:'.mp4', bytes }
  }
  return { extension:asset.extension, bytes:await asset.read() }
}

module.exports = { readCloudReference }
