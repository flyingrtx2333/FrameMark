const fs = require('node:fs/promises')
const { spawn } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const path = require('node:path')
const { sshArgs } = require('../local-h3.cjs')
const { stageGpu } = require('../machine-defaults.cjs')
const { cyclesProfile } = require('./cycles-profile.cjs')
const { airReview, eligible } = require('./air-review.cjs')
const { launch } = require('./remote-scene.cjs')
const { masterReceiver } = require('./master-receiver.cjs')
const { bake } = require('./bake.mjs')
const { frameSize, frameCount, masterCount, clock, usesHdr } = require('./delivery.mjs')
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
const { copyEngine, engineFiles } = require('./engine-bundle.cjs')
const output = path.join(__dirname, 'output.py')
const reconstruction = path.join(__dirname, 'reconstruction.py')
const neuralKernels = Object.freeze(['reconstruct.cl', 'reconstruct_gpu.py'])
const linearKernels = Object.freeze(['linear.cl', 'reconstruct_gpu.py'])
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
  // Only retry a disconnected file copy. The destination is job-local until
  // validation succeeds. Never replay a remote process or a cancelled write.
  async function copy(args) {
    try {
      return await exec('scp', args, { signal })
    } catch (error) {
      const reason = error.message.toLowerCase()
      if (signal.aborted || !['timeout, server', 'connection closed', 'connection reset', 'broken pipe',
        'connection timed out'].some(message => reason.includes(message))) throw error
      await delay(1500, undefined, { signal })
      return exec('scp', args, { signal })
    }
  }
  const upload = (files, to) => copy([...flags, '--', ...files, host + ':' + to])
  const download = (file, to, recursive = false) =>
    copy([...flags, ...(recursive ? ['-r'] : []), '--', host + ':' + file, to])
  return { run, upload, download }
}
async function convert(dir, input) {
  await copyEngine(dir, true)
  await fs.writeFile(path.join(dir, 'shot.json'), JSON.stringify({ convert: input }))
  await exec(localBlender, args, { cwd: dir, timeout: 180000 })
}
async function preflight({ directory, host, settings, shot, signal }) {
  let reviewRuntime
  signal.throwIfAborted()
  const stat = await fs.statfs(directory)
  const available = stat.bavail * stat.bsize
  const localDevice = process.platform === 'darwin' ? 'METAL' : process.platform === 'win32' ? 'OPTIX' : 'CPU'
  if (stageGpu && !['remote', 'auto'].includes(settings.device)) throw Error('当前三维渲染仅使用 RTX 4080')
  if ((stageGpu || settings.device === 'remote') && !host) throw Error('未配置远程渲染主机')
  let machine = settings.device === 'local' || !host ? null : remote(host, signal)
  if (machine) {
    try {
      const review = stageGpu && shot && eligible(shot, settings)
      const result = await machine.run(
        "if (!(Test-Path '" +
          winBlender +
          "')) {exit 1};nvidia-smi --query-gpu=memory.free,name" +
          (review ? ',driver_version,uuid' : '') + ' --format=csv,noheader,nounits' +
          (review ? "; (Get-Item -LiteralPath '" + winBlender + "').LastWriteTimeUtc.Ticks" : ''),
        { timeout: 12000 },
      )
      const cards = result.trim().split('\n')
      if (review) {
        const stamp = cards.pop()?.trim()
        const [, gpu, driver, uuid] = cards[0]?.split(',').map(part => part.trim()) || []
        if (stamp && driver && uuid) reviewRuntime = [host, winBlender, stamp, gpu, driver, uuid]
      }
      if (stageGpu && (cards.length !== 1 || cards[0].split(',')[1]?.trim() !== stageGpu))
        throw Error('未确认 RTX 4080，已停止渲染')
      if (!(Number.parseInt(result, 10) >= 2300)) throw Error('显存不足')
    } catch (e) {
      if (signal.aborted || stageGpu || settings.device === 'remote') throw e
      machine = null
    }
  }
  if (!machine)
    await fs.access(localBlender).catch(() => {
      throw Error('找不到本机 Blender')
    })
  return { machine, available, reviewRuntime, device: machine ? 'OPTIX' : localDevice }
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
  previous,
  linearRevision = 2,
  directionRevision,
  reflectionRevision,
  linearGpu = false,
  prunePasses = false,
  boundVolumes = false,
  pathRevision,
  archiveVersion,
  backend,
  repair,
}) {
  const { machine, device } = backend
  if (stageGpu && (!machine || device !== 'OPTIX')) throw Error('RTX 4080 节点不可用')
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
  const { height, samples, frame, rate = '30', master = false, view = 'AgX', passes = [] } = settings
  const still = Number.isInteger(frame)
  const total = frames(segment),
    count = frameCount(segment, settings)
  const transport = usesHdr(settings.filmFilter)
  const profile = transport ? cyclesProfile() : null
  const start = still ? frame : transport ? 0 : settings.outputRange?.[0] ?? 0
  const end = still ? frame : transport ? frameCount(segment, {rate}) - 1 : start + count - 1
  const resolution = frameSize(ratio, height)
  const cache = !repair && machine && device === 'OPTIX' && backend.reviewRuntime &&
    snapshot.fingerprint && eligible(shot, settings) && airReview(directory, snapshot, backend.reviewRuntime)
  if (cache) {
    const bytes = await cache.read()
    signal.throwIfAborted()
    if (bytes) {
      progress(1, '已复用校验通过的体积光审片')
      Object.assign(stats, { resumed: count, reviewCacheHit: true, elapsedMs: Date.now() - started, probeMs: backend.probeMs })
      return { bytes, still, resolution, device, duration: count / clock(rate).fps, stats }
    }
  }
  await fs.mkdir(dir, { recursive: true })
  const target = home + '/' + token
  const receiver = machine && transport && master && !repair && !still
    ? masterReceiver({
        dir, directory, previous, target, download: machine.download, signal, count: masterCount(segment, settings),
        first: settings.masterRange?.[0] ?? settings.outputRange?.[0] ?? 0, fingerprint: snapshot.fingerprint,
      })
    : null
  const delivery = {
    requiredGpu: stageGpu,
    linkRigs: !!machine,
    rate,
    master,
    view,
    passes,
    still,
    sampling: settings.sampling,
    reflectionRevision,
    filmFilter: settings.filmFilter,
    temporal: settings.temporal,
    hashes: snapshot.assets,
    outputRange: settings.outputRange,
    masterRange: settings.masterRange,
    temporalMode: settings.temporalMode,
    linearRevision: settings.temporalMode === 'linear' ? linearRevision : undefined,
    linearGpu: linearGpu && transport && settings.temporalMode === 'linear' && machine && device === 'OPTIX' ? true : undefined,
    masterLayout: settings.masterLayout,
    prores: settings.prores,
    indirectClamp: settings.indirectClamp,
    lightSampling: settings.lightSampling,
    prunePasses: transport && prunePasses,
    boundVolumes: transport && boundVolumes && settings.lightSampling === 'classic',
    pathRevision: machine && transport && !still && stageGpu ? pathRevision : undefined,
    archiveVersion: transport ? archiveVersion : undefined,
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
    directionRevision,
    {directory, stats, signal, version:snapshot.executor?.version},
  )
  // A linear repair uses the same neighbour pass as the original take.
  const kernels = delivery.linearGpu ? [...linearKernels] : delivery.sampling === 'neural' && !repair ? neuralKernels : []
  if (delivery.sampling === 'varianceGpu') {
    if (!machine || device !== 'OPTIX' || !stageGpu) throw Error('GPU 方差补算需要 4080 节点')
    if (!delivery.linearGpu) kernels.push('reconstruct_gpu.py')
    kernels.push('sampling_gpu.py', 'sampling.cl')
  }
  await copyEngine(dir)
  signal.throwIfAborted()
  for (const name of kernels) if (!engineFiles.includes(name)) await fs.copyFile(path.join(__dirname, name), path.join(dir, name))
  await fs.copyFile(output, path.join(dir, 'output.py'))
  if (shot.nodes.some(n => n.finishes?.some(f => f.portrait?.curves || f.portrait?.zones || f.portrait?.pigment)))
    await fs.copyFile(path.join(__dirname, 'portrait.py'), path.join(dir, 'portrait.py'))
  if (shot.nodes.some(n => n.support))
    await fs.copyFile(path.join(__dirname, 'grounding.py'), path.join(dir, 'grounding.py'))
  if (transport) for (const script of ['linear.py', 'transport.py', 'pass_cache.py', 'exr_blocks.py'])
    await fs.copyFile(path.join(__dirname, script), path.join(dir, script))
  if (['variance', 'varianceGpu'].includes(delivery.sampling))
    await fs.copyFile(path.join(__dirname, 'variance.py'), path.join(dir, 'variance.py'))
  if (delivery.temporal) await fs.copyFile(reconstruction, path.join(dir, 'reconstruction.py'))
  if (delivery.sampling === 'neural') await fs.copyFile(path.join(__dirname, 'neural.py'), path.join(dir, 'neural.py'))
  const check = {}
  if (machine) {
    for (const [id, value] of Object.entries(snapshot.assets)) {
      const name = path.basename(files[id])
      if (assets.has(name)) check[name] = value
    }
    if (Object.keys(check).length !== assets.size) throw Error('场景素材缺少校验值')
    await fs.writeFile(path.join(dir, 'assets.json'), JSON.stringify(check))
  }
  const videoArgs = videoArguments(rate, count)
  const prores = settings.prores && !repair
  const hqArgs = [...videoArgs.slice(0,videoArgs.indexOf('-pix_fmt')), '-vf', 'scale=out_color_matrix=bt709:out_range=tv',
    '-pix_fmt','yuv422p10le','-c:v','prores_ks','-profile:v','3','-color_primaries','bt709','-color_trc','bt709',
    '-colorspace','bt709','master.mov']
  const filename = still ? 'frame-000001.png' : 'movie.mp4'
  const line = (row) => {
    if (row.startsWith('FM_PAIR ')) return receiver?.offer(row)
    profile?.line(row)
    if (row.startsWith('FM_STATS ')) {
      try { Object.assign(stats, JSON.parse(row.slice(9))) } catch { /* interrupted log line */ }
    }
    if (!row.startsWith('FM_FRAME ')) return
    const [, current, n, mode, history, meanSamples, future, compute, ms] = row.split(' ')
    const done = Number(current),
      total = Number(n)
    if (!Number.isInteger(done) || !Number.isInteger(total) || total < 1) return
    if (done === 1) stats.firstReceiptMs = Date.now() - started
    if (done === 2 && stats.firstReceiptMs != null) stats.secondReceiptGapMs = Date.now() - started - stats.firstReceiptMs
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
      (machine ? '4080' : '本机') + ' · ' + (mode === 'rendered' ? '' : '复用 ') + current + ' / ' + n +
        (done === 1 && stats.deferredPhysics ? ' · 解算角色动态' : ''),
    )
  }
  if (machine) {
    const { run, upload, download } = machine
    try {
      await run("New-Item -Force -ItemType Directory '" + target + "','" + home + "/cache' | Out-Null")
      const inputs = (await fs.readdir(dir)).filter(
        (x) =>
          [...engineFiles, 'output.py', 'grounding.py', 'linear.py', 'transport.py', 'pass_cache.py', 'exr_blocks.py',
            'variance.py', 'portrait.py', 'reconstruction.py', 'neural.py', 'assets.json', 'shot.json'].includes(x) ||
          /^rig-\d+\.glb(?:\.delta)?$/.test(x),
      )
      stats.rigBytes = 0
      for (const name of inputs)
        if (name.startsWith('rig-')) stats.rigBytes += (await fs.stat(path.join(dir, name))).size
      inputs.push(...kernels.filter(name=>!inputs.includes(name)))
      for (let i = 0; i < inputs.length; i += 32)
        await upload(
          inputs.slice(i, i + 32).map((name) => path.join(dir, name)),
          target + '/',
        )
      // A standard review has no concurrent EXR receiver. Encode on the same
      // connection after Blender succeeds, keeping exactly the same arguments.
      const inlineEncode = cache && !still && !repair
      const command =
        "& '" +
        winBlender +
        "' " +
        [...args.slice(0, -1), target].join(' ') +
        '; if ($LASTEXITCODE) {exit $LASTEXITCODE}' +
        (inlineEncode ? '; & ffmpeg ' + videoArgs.join(' ') + '; exit $LASTEXITCODE' : '')
      await launch({
        machine, target, assets, command, line,
        ready(cached, uploaded, uploadedBytes) {
          stats.sceneReadyMs = Date.now() - started
          stats.cachedAssets = cached
          stats.uploadedAssets = uploaded
          stats.uploadedAssetBytes = uploadedBytes
          stats.probeMs = backend.probeMs
          stats.probeAttempts = backend.probeAttempts
          progress(0, '场景就绪 · ' + device)
        },
      })
      const encodeStart = Date.now()
      if (receiver) stats.pairsBeforeEncode = receiver.progress()
      if (!still && !repair && !inlineEncode)
        await run("Set-Location '" + target + "'; & ffmpeg " + videoArgs.join(' ') + '; exit $LASTEXITCODE')
      if (prores) {
        await run("Set-Location '" + target + "'; & ffmpeg " + hqArgs.join(' ') + '; exit $LASTEXITCODE')
      }
      const receiveStart = Date.now()
      if (transport && !still && !repair) stats.encodeMs = receiveStart - encodeStart
      if (prores) await download(target + '/master.mov', path.join(dir, 'master.mov'))
      progress(0.98, '取回画面')
      if (master) {
        // Fetch the small inventory before reserving space on the editing machine.
        const inventory = path.join(dir, 'receive.json')
        await download(target + '/exr/manifest.json', inventory)
        if (receiver) {
          Object.assign(stats, await receiver.finish(inventory))
        } else {
          const { frames: completed } = JSON.parse(await fs.readFile(inventory, 'utf8'))
          const bytes = completed.reduce((sum, f) => sum + f.bytes + (f.aux?.bytes ?? 0), 0)
          const disk = await fs.statfs(dir)
          if (bytes + 256 * 1024 ** 2 > disk.bavail * disk.bsize) throw Error('本机母版空间不足，远程帧已保留')
          await download(target + '/exr', dir, true)
        }
      }
      if (!repair) await download(target + '/' + filename, path.join(dir, filename))
      if (transport) stats.receiveMs = Date.now() - receiveStart
    } catch (e) {
      await receiver?.stop()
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
    if (prores) await exec(ffmpeg, hqArgs, { cwd: dir, signal })
  }
  const bytes = repair ? undefined : await fs.readFile(path.join(dir, filename))
  if (!repair && !bytes.length) throw Error('渲染结果为空')
  const mezzanine = prores ? await fs.readFile(path.join(dir, 'master.mov')) : undefined
  let sequence
  if (master) {
    progress(0.99, '校验母版')
    const publishStart = Date.now()
    sequence = await publish({ directory, dir, snapshot, signal, count: masterCount(segment, settings), source: repair?.source, only: repair?.only })
    if (transport) stats.publishMs = Date.now() - publishStart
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
  if (cache && !signal.aborted) await cache.write(bytes)
  const timings = profile?.summary()
  if (timings) stats.cycles = timings
  stats.elapsedMs = Date.now() - started
  return { bytes, prores: mezzanine, still, resolution, device, master: sequence, duration: count / clock(rate).fps, stats }
}
module.exports = { render, preflight, convert, exec, localBlender, videoArguments, neuralKernels, linearKernels }
