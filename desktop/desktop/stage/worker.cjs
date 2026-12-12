const fs = require('node:fs/promises')
const { spawn } = require('node:child_process')
const path = require('node:path')
const { sshArgs } = require('../local-h3.cjs')
const { bake } = require('./bake.mjs')
const { frameSize, frameCount, clock } = require('./delivery.mjs')
const { publish } = require('./masters.cjs')
const { frames } = require('./timeline.mjs')

const home = 'D:/FrameMark3D'
const winBlender = home + '/blender-4.5.17-windows-x64/blender.exe'
const localBlender =
  process.env.FRAMEMARK_BLENDER ||
  (process.platform === 'darwin'
    ? path.join(
        require('node:os').homedir(),
        'Library/Application Support/FrameMark/local-models/stage/Blender.app/Contents/MacOS/Blender',
      )
    : winBlender)
const engine = path.join(__dirname, 'engine.py')
const output = path.join(__dirname, 'output.py')
const reconstruction = path.join(__dirname, 'reconstruction.py')
const neuralKernels = Object.freeze(['reconstruct.cl', 'reconstruct_gpu.py'])
const app = path.resolve(__dirname, '../..')
const metalLibrary = path.join(
  path.basename(app) === 'app.asar' ? path.dirname(app) : path.join(app, '.vendor', 'mac', process.arch),
  'stage-reconstruct.dylib',
)
const args = [
  '--background',
  '--factory-startup',
  '--disable-autoexec',
  '--python-exit-code',
  '12',
  '--python',
  'engine.py',
  '--',
  '.',
]
function exec(file, argv, { cwd, signal, line, timeout } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(file, argv, { cwd, signal, timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let tail = '',
      partial = ''
    const collect = (data) => {
      partial += data
      const lines = partial.split('\n')
      partial = lines.pop().slice(-8192)
      for (const row of lines) {
        line?.(row.trim())
        tail = (tail + row + '\n').slice(-4000)
      }
    }
    proc.stdout.on('data', collect)
    proc.stderr.on('data', collect)
    // Wait for a cancelled writer to close before allowing a retry.
    let failure
    proc.on('error', (error) => {
      failure = error
    })
    proc.on('close', (code) =>
      failure
        ? reject(failure)
        : code === 0
          ? resolve(tail)
          : reject(Error((tail + partial).trim().slice(-1250) || '渲染器意外退出')),
    )
  })
}
function remote(host, signal) {
  const flags = sshArgs(host)
  const run = (cmd, opts = {}) =>
    exec(
      'ssh',
      [
        ...flags,
        '-T',
        '--',
        host,
        'powershell',
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from("$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';" + cmd, 'utf16le').toString(
          'base64',
        ),
      ],
      { signal, ...opts },
    )
  const upload = (files, to) => exec('scp', [...flags, '--', ...files, host + ':' + to], { signal })
  const download = (file, to, recursive = false) =>
    exec('scp', [...flags, ...(recursive ? ['-r'] : []), '--', host + ':' + file, to], { signal })
  return { run, upload, download }
}
async function convert(dir, input) {
  await fs.copyFile(engine, path.join(dir, 'engine.py'))
  await fs.writeFile(path.join(dir, 'shot.json'), JSON.stringify({ convert: input }))
  await exec(localBlender, args, { cwd: dir, timeout: 180000 })
}
async function preflight({ directory, host, settings, signal }) {
  signal.throwIfAborted()
  const stat = await fs.statfs(directory)
  const available = stat.bavail * stat.bsize
  const localDevice = process.platform === 'darwin' ? 'METAL' : process.platform === 'win32' ? 'OPTIX' : 'CPU'
  if (settings.device === 'remote' && !host) throw Error('未配置远程渲染主机')
  let machine = settings.device === 'local' || !host ? null : remote(host, signal)
  if (machine) {
    try {
      const result = await machine.run(
        "if (!(Test-Path '" +
          winBlender +
          "')) {exit 1};nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits",
        { timeout: 12000 },
      )
      if (!(Number.parseInt(result, 10) >= 2300)) throw Error('显存不足')
    } catch (e) {
      if (signal.aborted || settings.device === 'remote') throw e
      machine = null
    }
  }
  if (!machine)
    await fs.access(localBlender).catch(() => {
      throw Error('找不到本机 Blender')
    })
  return { machine, available, device: machine ? 'OPTIX' : localDevice }
}
function videoArguments(rate, count) {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-framerate',
    rate,
    '-start_number',
    '1',
    '-i',
    'frame-%06d.png',
    '-frames:v',
    String(count),
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '14',
    '-movflags',
    '+faststart',
    'movie.mp4',
  ]
}
async function render({
  directory,
  ffmpeg,
  shot,
  segment,
  files,
  ratio,
  settings,
  signal,
  progress,
  token,
  snapshot,
  backend,
  repair,
}) {
  const { machine, device } = backend
  const started = Date.now()
  const stats = { rendered: 0, held: 0, resumed: 0, filtered: 0 }
  let measured = 0,
    sampleSum = 0,
    historySum = 0,
    futureSum = 0,
    reconstructionMs = 0,
    metalFrames = 0,
    openclFrames = 0,
    cpuFrames = 0
  const dir = path.join(directory, 'stage-cache', token)
  await fs.mkdir(dir, { recursive: true })
  const { height, samples, frame, rate = '30', master = false, view = 'AgX', passes = [] } = settings
  const still = Number.isInteger(frame)
  const total = frames(segment),
    count = frameCount(segment, settings)
  const start = still ? frame : 0,
    end = still ? frame : count - 1
  const resolution = frameSize(ratio, height)
  const target = home + '/' + token
  const delivery = {
    rate,
    master,
    view,
    passes,
    still,
    sampling: settings.sampling,
    temporal: settings.temporal,
    fingerprint: snapshot.fingerprint,
    only: repair?.only,
  }
  progress(0, '准备场景')
  const assets = await bake(
    shot,
    files,
    dir,
    total,
    start,
    end,
    resolution,
    device,
    samples,
    settings.profile,
    delivery,
  )
  // Repairs reproduce path sampling but never run the temporal GPU pass.
  const kernels = delivery.sampling === 'neural' && !repair ? neuralKernels : []
  await fs.copyFile(engine, path.join(dir, 'engine.py'))
  signal.throwIfAborted()
  for (const name of kernels) await fs.copyFile(path.join(__dirname, name), path.join(dir, name))
  await fs.copyFile(output, path.join(dir, 'output.py'))
  if (delivery.temporal) await fs.copyFile(reconstruction, path.join(dir, 'reconstruction.py'))
  if (delivery.sampling === 'neural') await fs.copyFile(path.join(__dirname, 'neural.py'), path.join(dir, 'neural.py'))
  if (machine) {
    const check = {}
    for (const [id, value] of Object.entries(snapshot.assets)) {
      const name = path.basename(files[id])
      if (assets.has(name)) check[name] = value
    }
    await fs.writeFile(path.join(dir, 'assets.json'), JSON.stringify(check))
  }
  const videoArgs = videoArguments(rate, count)
  const filename = still ? 'frame-000001.png' : 'movie.mp4'
  const line = (row) => {
    if (!row.startsWith('FM_FRAME ')) return
    const [, current, n, mode, history, meanSamples, future, compute, ms] = row.split(' ')
    const done = Number(current),
      total = Number(n)
    if (!Number.isInteger(done) || !Number.isInteger(total) || total < 1) return
    if (mode === 'cached') stats.resumed++
    else if (mode === 'held') stats.held++
    else stats.rendered++
    if (Number(history) > 0 || Number(future) > 0) stats.filtered++
    if (Number(history) > 0) historySum += Number(history)
    if (Number(future) > 0) futureSum += Number(future)
    if (mode === 'rendered' && (compute === 'METAL' || compute === 'OPENCL' || compute === 'CPU')) {
      if (compute === 'METAL') metalFrames++
      else if (compute === 'OPENCL') openclFrames++
      else cpuFrames++
      reconstructionMs += Number(ms)
    }
    if (Number(meanSamples) > 0) {
      sampleSum += Number(meanSamples)
      measured++
    }
    progress(
      (0.93 * done) / total,
      (machine ? '4080' : '本机') + ' · ' + (mode === 'rendered' ? '' : '复用 ') + current + ' / ' + n,
    )
  }
  if (machine) {
    const { run, upload, download } = machine
    try {
      await run("New-Item -Force -ItemType Directory '" + target + "','" + home + "/cache' | Out-Null")
      // Bound each encoded command so a large library stays within the
      // Windows command line length limit, including the PowerShell wrapper.
      const names = [...assets.keys()]
      for (let i = 0; i < names.length; i += 8) {
        const chunk = names.slice(i, i + 8)
        const missing = await run(
          chunk
            .map((file) => "if (!(Test-Path '" + home + '/cache/' + file + "')){Write-Output '" + file + "'}")
            .join(';'),
        )
        for (const name of chunk) {
          if (!missing.includes(name)) continue
          await upload([assets.get(name)], target + '/' + name + '.part')
          await run("Move-Item -Force '" + target + '/' + name + ".part' '" + home + '/cache/' + name + "'")
        }
        const links = chunk
          .map(
            (name) =>
              "if (!(Test-Path '" +
              name +
              "')){New-Item -ItemType HardLink -Path '" +
              name +
              "' -Target '" +
              home +
              '/cache/' +
              name +
              "' | Out-Null}",
          )
          .join(';')
        await run("Set-Location '" + target + "';" + links)
      }
      const inputs = (await fs.readdir(dir)).filter(
        (x) =>
          ['engine.py', 'output.py', 'reconstruction.py', 'neural.py', 'assets.json', 'shot.json'].includes(x) ||
          (x.startsWith('rig-') && x.endsWith('.glb')),
      )
      inputs.push(...kernels)
      for (let i = 0; i < inputs.length; i += 32)
        await upload(
          inputs.slice(i, i + 32).map((name) => path.join(dir, name)),
          target + '/',
        )
      const command =
        "Set-Location '" +
        target +
        "'; & '" +
        winBlender +
        "' " +
        [...args.slice(0, -1), target].join(' ') +
        '; if ($LASTEXITCODE) {exit $LASTEXITCODE}'
      await run(command, { line })
      if (!still && !repair)
        await run("Set-Location '" + target + "'; & ffmpeg " + videoArgs.join(' ') + '; exit $LASTEXITCODE')
      progress(0.98, '取回画面')
      if (master) {
        // Fetch the small inventory before reserving space on the editing machine.
        const inventory = path.join(dir, 'receive.json')
        await download(target + '/exr/manifest.json', inventory)
        const { frames: completed } = JSON.parse(await fs.readFile(inventory, 'utf8'))
        const bytes = completed.reduce((sum, f) => sum + f.bytes, 0)
        const disk = await fs.statfs(dir)
        if (bytes + 256 * 1024 ** 2 > disk.bavail * disk.bsize) throw Error('本机母版空间不足，远程帧已保留')
        await download(target + '/exr', dir, true)
      }
      if (!repair) await download(target + '/' + filename, path.join(dir, filename))
    } catch (e) {
      if (signal.aborted)
        await run(
          "Get-CimInstance Win32_Process -Filter \"Name='blender.exe'\" | Where-Object {$_.CommandLine -like '*" +
            token +
            "*'} | ForEach-Object {Stop-Process -Id $_.ProcessId}",
          { signal: undefined, timeout: 8000 },
        ).catch(() => {})
      throw e
    }
  } else {
    for (const [name, file] of assets)
      await fs.link(file, path.join(dir, name)).catch((e) => {
        if (e.code !== 'EEXIST') throw e
      })
    const accelerate = device === 'METAL' && delivery.sampling === 'neural' && !repair
    await exec(localBlender, accelerate ? [...args, metalLibrary] : args, { cwd: dir, signal, line })
    if (!still && !repair) await exec(ffmpeg, videoArgs, { cwd: dir, signal })
  }
  const bytes = repair ? undefined : await fs.readFile(path.join(dir, filename))
  if (!repair && !bytes.length) throw Error('渲染结果为空')
  let sequence
  if (master) {
    progress(0.99, '校验母版')
    sequence = await publish({ directory, dir, snapshot, signal, count, source: repair?.source, only: repair?.only })
  }
  if (machine)
    await machine.run("Remove-Item -LiteralPath '" + target + "' -Recurse -Force", { timeout: 20000 }).catch(() => {})
  await fs.rm(dir, { recursive: true, force: true })
  if (measured) stats.meanSamples = Math.round((100 * sampleSum) / measured) / 100
  if (delivery.sampling === 'neural' && !repair) {
    stats.historyFraction = Math.round((10000 * historySum) / count) / 10000
    stats.futureFraction = Math.round((10000 * futureSum) / count) / 10000
    stats.reconstructionMs = Math.round(reconstructionMs * 100) / 100
    stats.metalFrames = metalFrames
    stats.openclFrames = openclFrames
    stats.cpuFrames = cpuFrames
  }
  stats.elapsedMs = Date.now() - started
  return { bytes, still, resolution, device, master: sequence, duration: count / clock(rate).fps, stats }
}
module.exports = { render, preflight, convert, exec, localBlender, videoArguments, neuralKernels }
