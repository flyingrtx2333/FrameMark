// Generate a blank reference project offline. No Unreal binaries or content
// are bundled. Calling the script never launches an editor or a remote job.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { nativeLayout } from './stage-reference/layout.mjs'
import { calibration, layout, liveLayout } from './stage-fixtures.mjs'

const { values, positionals } = parseArgs({
  options: {
    layout: { type: 'boolean' },
    live: { type: 'boolean' },
    input: { type: 'string' },
    rate: { type: 'string', default: '30' },
  },
  allowPositionals: true,
})
if (
  positionals.length !== 1 ||
  [values.layout, values.live, values.input].filter(Boolean).length > 1 ||
  (values.live && values.rate !== '30')
) {
  throw Error('node scripts/prepare-stage-reference.mjs 新工程目录 [--live | --layout | --input 镜头.json] [--rate 30]')
}
const { shot, seconds } = values.input
  ? JSON.parse(await readFile(values.input, 'utf8'))
  : values.layout || values.live
    ? { shot: values.live ? liveLayout() : layout(), seconds: 4 }
    : { shot: calibration(), seconds: 0.2 }
if (!(seconds > 0 && seconds <= 600) || !Number.isFinite(seconds)) throw Error('请检查镜头秒数')
const spec = nativeLayout(shot, seconds, values.rate)
if (values.live) spec.live = true
const target = resolve(positionals[0])
const source = fileURLToPath(new URL('./stage-reference/', import.meta.url))
await mkdir(target)
await mkdir(join(target, 'Content'))
await mkdir(join(target, 'Config'))
for (const name of ['FrameMark.uproject', 'sequence.py', 'render.ps1'])
  await copyFile(join(source, name), join(target, name))
await copyFile(join(source, 'DefaultEngine.ini'), join(target, 'Config', 'DefaultEngine.ini'))
await writeFile(join(target, 'layout.json'), JSON.stringify(spec))
console.log(target, spec.objects.length, '个对象', spec.cuts.length, '个机位段', spec.frames.length, '帧')
