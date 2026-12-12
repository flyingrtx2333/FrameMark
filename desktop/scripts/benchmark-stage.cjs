// The geometry case uses its own temporary project and loopback server.
// All cases run with an isolated Electron profile.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

async function buildAndRun() {
  const { build } = await import('vite')
  const scenes = ['layout', 'calibration', 'live', 'district', 'edges', 'geometry', 'radiance'].filter((s) =>
    process.argv.includes('--' + s),
  )
  if (scenes.length > 1) throw Error('请选择一个基准场景')
  const bundle = process.argv.find((arg) => arg.startsWith('--bundle='))?.slice(9)
  const capture = process.argv.find((arg) => arg.startsWith('--capture='))?.slice(10)
  const local = scenes[0] === 'geometry' || scenes[0] === 'radiance'
  if (bundle && local) throw Error('此基准需要本机服务')
  if (bundle && capture) throw Error('跨设备基准与本机截图请分开运行')
  if (capture) fs.mkdirSync(capture, { recursive: false })
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'framemark-stage-'))
  try {
    await build({
      root: path.resolve(__dirname, '..'),
      configFile: false,
      publicDir: false,
      logLevel: 'error',
      define: {
        __STAGE_SCENE__: JSON.stringify(scenes[0] || 'waterfront'),
        __STAGE_CAPTURE__: JSON.stringify(!!capture || !!bundle),
      },
      build: {
        outDir: temp,
        emptyOutDir: false,
        lib: {
          entry: path.join(__dirname, local ? 'stage-' + scenes[0] + '.mjs' : 'stage-workload.mjs'),
          formats: ['iife'],
          name: 'StageBenchmark',
          fileName: () => 'workload.js',
        },
      },
    })
    fs.writeFileSync(
      path.join(temp, 'index.html'),
      `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'unsafe-inline'">
      <canvas style="width:1920px;height:1080px"></canvas><script src="./workload.js"></script>`,
    )
    // Run this exact compiled workload on a second machine with the same
    // Electron version. Include no user profile, project data or node_modules.
    if (bundle) {
      fs.mkdirSync(bundle)
      fs.copyFileSync(__filename, path.join(bundle, 'benchmark-stage.cjs'))
      for (const name of fs.readdirSync(temp))
        fs.cpSync(path.join(temp, name), path.join(bundle, name), { recursive: true })
      return
    }
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(require('electron'), [__filename, temp, ...(local ? ['--' + scenes[0]] : [])], {
      stdio: 'inherit',
      env,
    })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
    if (!process.exitCode && capture)
      for (const name of fs.readdirSync(temp).filter((n) => n.endsWith('.png')))
        fs.copyFileSync(path.join(temp, name), path.join(capture, name), fs.constants.COPYFILE_EXCL)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function measure() {
  const { app, BrowserWindow } = require('electron')
  const bundled = fs.existsSync(path.join(__dirname, 'workload.js'))
  const temp = bundled ? __dirname : process.argv[2]
  const geometry = !bundled && process.argv.includes('--geometry')
  const radiance = !bundled && process.argv.includes('--radiance')
  // On Windows Chromium can hold profile files until the GPU process exits.
  // Keep the profile inside the disposable bundle, never in the user's app.
  const session = bundled ? path.join(temp, 'profile') : temp
  if (bundled) fs.mkdirSync(session)
  app.setPath('userData', session)
  app.setPath('sessionData', session)
  app.dock?.hide()
  await app.whenReady()
  const server = (geometry || radiance) && (await require('./stage-ridge.cjs').prepare(temp, radiance))
  const win = new BrowserWindow({
    show: false,
    ...(geometry ? { width: 1200, height: 800 } : {}),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  const report = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('视口基准超时')), 120000)
    win.webContents.on('render-process-gone', (_, event) => reject(Error(event.reason)))
    win.webContents.on('console-message', ({ message, level }) => {
      if (level === 'error') reject(Error(message))
      if (geometry && message.startsWith('stage-pick=')) {
        const { x, y } = JSON.parse(message.slice('stage-pick='.length))
        for (const type of ['mouseDown', 'mouseUp'])
          win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 })
      }
      if (message.startsWith('stage-frame=')) {
        const { file, data } = JSON.parse(message.slice('stage-frame='.length))
        if (file !== path.basename(file) || !file.endsWith('.png')) return reject(Error('帧文件名无效'))
        fs.writeFileSync(path.join(temp, file), Buffer.from(data, 'base64'), { flag: 'wx' })
      }
      if (message.startsWith('stage-result=')) {
        clearTimeout(timeout)
        resolve(JSON.parse(message.slice('stage-result='.length)))
      }
    })
    if (server) win.loadURL(server.origin).catch(reject)
    else win.loadFile(path.join(temp, 'index.html')).catch(reject)
  })
  if (server) {
    win.destroy()
    await server.close()
  }
  const system = {
    platform: os.platform(),
    cpu: os.cpus()[0]?.model,
    ramGiB: Math.round(os.totalmem() / 2 ** 30),
    electron: process.versions.electron,
  }
  const output = JSON.stringify({ system, ...report }, null, 2)
  if (bundled) fs.writeFileSync(path.join(temp, 'report.json'), output, { flag: 'wx' })
  console.log(output)
  app.quit()
}

if (process.versions.electron) {
  measure().catch((error) => {
    console.error(error)
    require('electron').app.exit(1)
  })
} else {
  buildAndRun().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
