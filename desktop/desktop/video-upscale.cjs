const { execFile } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const fsp = require('node:fs/promises')
const { promisify } = require('node:util')
const { sshArgs } = require('./local-h3.cjs')

const exec = promisify(execFile)
const defaultUpscaleHost = require('./machine-defaults.cjs').renderHost
const defaultUpscaleModel = 'RealESRGAN_x2plus'
const seedModel = 'SeedVR2 3B FP8'
const upscaleModels = [defaultUpscaleModel, seedModel]
const root = 'D:/ComfyUI-H3'
const validUpscaleHost = host => typeof host === 'string' && /^[a-z0-9][a-z0-9._-]{0,62}$/i.test(host)
let queue = Promise.resolve()

function upscaleVideo({ host, model = defaultUpscaleModel, source, output, targetHeight, onProgress, signal }) {
  if (!validUpscaleHost(host)) throw new Error('请在 AI 接口中填写超分机器的 SSH 主机名')
  if (!upscaleModels.includes(model)) throw new Error('请选择有效的超分模型')
  const useSeed = model === seedModel
  const modelArgs = useSeed ? `'${root}/FrameMark-SeedVR2' --seedvr2` : `'${root}/ComfyUI/models/upscale_models/${defaultUpscaleModel}.pth'`
  const task = queue.then(async () => {
    signal?.throwIfAborted()
    const remote = root + '/framemark-upscale-' + randomUUID()
    const worker = output + '.py'
    const extension = path.extname(source).toLowerCase()
    if (!['.mp4', '.webm', '.mov'].includes(extension)) throw new Error('此视频格式无法超分')
    const input = remote + '/input' + extension
    const copyOptions = sshArgs(host)
    const shell = (script, options) => exec('ssh', [...copyOptions, '-T', '--', host,
      'powershell', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], options)
    const run = { signal, timeout: 30 * 60 * 1000, windowsHide: true }
    const started = Date.now()
    try {
      await fsp.writeFile(worker, await fsp.readFile(path.join(__dirname, 'video-upscale.py')))
      onProgress?.({ progress: 10, message: '正在上传到超分机器' })
      await shell(`$ErrorActionPreference='Stop'; New-Item -ItemType Directory '${remote}' | Out-Null`, run)
      const script = remote + '/video-upscale.py'
      await exec('scp', [...copyOptions, '--', source, `${host}:${input}`], run)
      await exec('scp', [...copyOptions, '--', worker, `${host}:${script}`], run)
      onProgress?.({ progress: 25, message: `正在执行 ${targetHeight}P 超分 · ${model}` })
      const { stdout } = await require('./voice/resident.cjs').withVideo(host, () => shell(
        `& '${root}/.venv/Scripts/python.exe' '${script}' '${input}' '${remote}/output.mp4' ${modelArgs} --target-height ${targetHeight}; exit $LASTEXITCODE`,
        useSeed ? { ...run, timeout: 0 } : run))
      const result = JSON.parse(stdout.trim().split(/\r?\n/).at(-1))
      onProgress?.({ progress: 90, message: '正在取回超分视频' })
      await exec('scp', [...copyOptions, '--', `${host}:${remote}/output.mp4`, output], run)
      return { ...result, model, elapsedSeconds: (Date.now() - started) / 1000 }
    } catch (error) {
      const detail = error.stderr?.trim().split(/\r?\n/).at(-1)
      throw new Error(detail ? `视频超分失败（${detail}）` : '视频超分失败，请检查 SSH 连接和超分环境')
    } finally {
      await fsp.rm(worker, { force: true }).catch(() => {})
      await shell(`Remove-Item -LiteralPath '${remote}' -Recurse -Force -ErrorAction SilentlyContinue`, { timeout: 5000, windowsHide: true }).catch(() => {})
    }
  })
  queue = task.catch(() => {})
  return task
}

module.exports = { defaultUpscaleHost, defaultUpscaleModel, upscaleModels, upscaleVideo, validUpscaleHost }
