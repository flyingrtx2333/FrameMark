// Build a new review take directly from the master. No scene, mesh or GPU
// render dependencies are needed for a Cryptomatte adjustment.
const fs = require('node:fs/promises')
const path = require('node:path')
const { manifest, names, hashFile } = require('./masters.cjs')
const { clock, frameLabel, frameSize } = require('./delivery.mjs')
const { exec, localBlender, videoArguments } = require('./worker.cjs')

async function grade({ directory, settings, token, progress, signal, ffmpeg, ratio }, master, edit) {
  const doc = await manifest(directory, master)
  const refine = edit.refineTransmission === true
  if (refine && (edit.layer !== 'Composite' || !doc.auxiliary?.includes('Filtered.Trans.R')))
    throw Error('母版缺少透射降噪通道')
  const obj = doc.objects[edit.object]
  if (!edit.layer && (!obj || !obj.objects?.length)) throw Error('找不到对象遮罩')
  const materials = Number.isInteger(edit.material)
  const mask = edit.layer ? [] : materials ? [obj.materials[edit.material]] : obj.objects
  if (!edit.layer && (!mask.length || mask.some((name) => typeof name !== 'string' || !name.startsWith('FM_'))))
    throw Error('遮罩编号无效')
  const still = Number.isInteger(edit.frame) || settings.frame != null
  const frames = still ? [doc.frames[edit.frame ?? 0]] : doc.frames
  const dir = path.join(directory, 'stage-cache', token)
  await fs.mkdir(dir, { recursive: true })
  try {
    const files = [],
      auxiliaries = []
    for (const item of frames) {
      signal.throwIfAborted()
      const filename = path.join(directory, 'media', names(master.id, item.index))
      if (
        (await hashFile(filename, signal).catch((e) => {
          if (e.code !== 'ENOENT') throw e
        })) !== item.sha256
      )
        throw Error('母版帧损坏，请先校验修复')
      files.push(filename)
      if (refine && !item.aux) throw Error('缺少辅助母版')
      if (item.aux && (!edit.layer || refine)) {
        const aux = path.join(directory, 'media', names(master.id, item.index, true))
        if ((await hashFile(aux, signal)) !== item.aux.sha256) throw Error('辅助母版损坏，请先校验修复')
        auxiliaries.push(aux)
      }
    }
    const resolution = frameSize(ratio, settings.height)
    await fs.writeFile(
      path.join(dir, 'grade.json'),
      JSON.stringify({
        files,
        auxiliaries,
        layer: edit.layer,
        refineTransmission: refine,
        mask,
        materials,
        ev: edit.ev,
        tint: edit.tint,
        depth: refine || (still && settings.profile === 'feature') ? '16' : '8',
        view: settings.view,
        exposure: doc.exposure,
        look: doc.look,
        resolution,
        composite: doc.channels.includes('Composite.Combined.R'),
      }),
    )
    for (const name of refine ? ['grade.py', 'transmission.py', 'linear.py'] : ['grade.py'])
      await fs.copyFile(path.join(__dirname, name), path.join(dir, name))
    await exec(
      localBlender,
      [
        '--background',
        '--factory-startup',
        '--disable-autoexec',
        '--python-exit-code',
        '12',
        '--python',
        'grade.py',
      ],
      {
        cwd: dir,
        signal,
        line(row) {
          if (!row.startsWith('FM_GRADE ')) return
          const done = Number(row.slice('FM_GRADE '.length))
          progress((0.96 * done) / files.length, '调色 · ' + done + ' / ' + files.length)
        },
      },
    )
    if (!still) await exec(ffmpeg, videoArguments(settings.rate, files.length), { cwd: dir, signal })
    const bytes = await fs.readFile(path.join(dir, still ? 'frame-' + frameLabel(0) + '.png' : 'movie.mp4'))
    return { bytes, still, resolution, device: '合成', master, duration: files.length / clock(settings.rate).fps }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
module.exports = { grade }
