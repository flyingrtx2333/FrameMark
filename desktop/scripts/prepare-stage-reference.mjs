// Generate a blank reference project offline. No Unreal binaries or content
// are bundled. Calling the script never launches an editor or a remote job.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { nativeLayout } from './stage-reference/layout.mjs'
import { detailChart } from './stage-reference/detail.mjs'
import { calibration, layout, liveLayout } from './stage-fixtures.mjs'

const { values, positionals } = parseArgs({
  options: {
    layout: { type: 'boolean' },
    live: { type: 'boolean' },
    detail: { type: 'boolean' },
    'path-tracer': { type: 'string' },
    input: { type: 'string' },
    exchange: { type: 'string' },
    range: { type: 'string' },
    rate: { type: 'string', default: '30' },
  },
  allowPositionals: true,
})
const samples = Number(values['path-tracer'] ?? (values.detail ? 64 : 0))
if (
  positionals.length !== 1 ||
  [values.layout, values.live, values.input, values.detail, values.exchange].filter(Boolean).length > 1 ||
  (values.range && !values.exchange) ||
  (values.exchange && !samples) ||
  ((values.live || values.detail) && values.rate !== '30') ||
  (values.live && values['path-tracer'] != null) ||
  (values['path-tracer'] != null && (!Number.isInteger(samples) || samples < 1 || samples > 1024))
) {
  throw Error(
    'node scripts/prepare-stage-reference.mjs 新工程目录 [--live | --layout | --detail | --input 镜头.json | --exchange shot.json --range 96:144] [--rate 30] [--path-tracer 64]',
  )
}
const detail = values.detail ? detailChart() : null
const { shot, seconds } =
  detail ??
  (values.input
    ? JSON.parse(await readFile(values.input, 'utf8'))
    : values.layout || values.live
      ? { shot: values.live ? liveLayout() : layout(), seconds: 4 }
      : { shot: calibration(), seconds: 0.2 })
if (!(seconds > 0 && seconds <= 600) || !Number.isFinite(seconds)) throw Error('请检查镜头秒数')
const exchange = values.exchange && (await import('./stage-reference/exchange.mjs'))
const spec = exchange
  ? await exchange.layoutFromExchange(values.exchange, values.range)
  : nativeLayout(shot, seconds, values.rate, detail?.resolution)
if (samples) spec.pathSamples = samples
if (values.live) spec.live = true
const target = resolve(positionals[0])
const source = fileURLToPath(new URL('./stage-reference/', import.meta.url))
await mkdir(target)
await mkdir(join(target, 'Content'))
await mkdir(join(target, 'Config'))
for (const name of ['FrameMark.uproject', 'sequence.py', 'render.ps1'])
  await copyFile(join(source, name), join(target, name))
if (exchange) {
  await exchange.writeAssets(target, spec)
  const project = JSON.parse(await readFile(join(target, 'FrameMark.uproject'), 'utf8'))
  project.Plugins.push({ Name: 'GeometryScripting', Enabled: true })
  await writeFile(join(target, 'FrameMark.uproject'), JSON.stringify(project, null, 2))
  await copyFile(join(source, 'exchange.py'), join(target, 'exchange.py'))
}
let ini = await readFile(join(source, 'DefaultEngine.ini'), 'utf8')
if (samples)
  ini = ini.replace(
    '[/Script/Engine.RendererSettings]',
    `[/Script/Engine.RendererSettings]
r.SkinCache.CompileShaders=True
r.RayTracing=True
r.PathTracing=True`,
  )
await writeFile(join(target, 'Config', 'DefaultEngine.ini'), ini)
if (detail) {
  const { bake } = await import('../desktop/stage/bake.mjs')
  const { chart, resolution } = detail
  await writeFile(join(target, 'chart.json'), JSON.stringify({ ...chart, resolution, shot }))
  for (const filmFilter of ['default', 'detail']) {
    const dir = join(target, 'cycles-' + filmFilter)
    await mkdir(dir)
    const { copyEngine } = await import('../desktop/stage/engine-bundle.cjs')
    await copyEngine(dir)
    await copyFile(new URL('../desktop/stage/output.py', import.meta.url), join(dir, 'output.py'))
    const delivery = {
      rate: values.rate,
      master: true,
      view: 'AgX',
      passes: [],
      sampling: 'uniform',
      filmFilter,
      fingerprint: 'detail-' + filmFilter + '-' + samples,
    }
    const count = spec.frames.length
    await bake(shot, {}, dir, count, 0, count - 1, resolution, 'OPTIX', samples, 'feature', delivery)
  }
}
await writeFile(join(target, 'layout.json'), JSON.stringify(spec))
console.log(target, spec.objects.length, '个对象', spec.cuts.length, '个机位段', spec.frames.length, '帧')
