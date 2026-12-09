const fs = require('node:fs/promises')
const path = require('node:path')

function transitionWindows(clips, durations, transitions) {
  const byFrom = new Map((transitions || []).map(item => [item.fromClipId, item]))
  const windows = []
  let time = 0
  for (let index = 0; index < clips.length - 1; index++) {
    time += durations[index]
    const left = clips[index], right = clips[index + 1]
    const transition = left.id && byFrom.get(left.id)
    if (!transition || !right.id || transition.toClipId !== right.id) continue
    const { direction, duration } = transition
    if (!['left', 'right'].includes(direction) || !Number.isFinite(duration) || duration < .2 || duration > .8) {
      throw new Error('甩镜转场参数无效')
    }
    const half = Math.min(duration, durations[index], durations[index + 1]) / 2
    if (half < .05) continue
    windows.push({ index, time, half, sign: direction === 'left' ? 1 : -1, sound: transition.sound !== false })
  }
  return windows
}

async function renderTransitions(run, ffmpeg, paths, durations, windows, width, height, fps) {
  const incoming = new Map(windows.map(window => [window.index + 1, window]))
  const outgoing = new Map(windows.map(window => [window.index, window]))
  for (const [index, input] of paths.entries()) {
    const enter = incoming.get(index), exit = outgoing.get(index)
    if (!enter && !exit) continue
    const entering = enter ? `pow(clip(1-ot/${enter.half},0,1),2)` : '0'
    const cut = exit ? Math.round(durations[index] * fps) / fps : 0
    const leaving = exit ? `pow(clip(1-(${cut}-ot)/${exit.half},0,1),2)` : '0'
    const pan = `(${exit?.sign || 0}*${leaving}-(${enter?.sign || 0}*${entering}))`
    const blur = Math.max(3, Math.round(width * .012))
    const filter = `zoompan=z='1+.28*(${entering}+${leaving})':x='(iw-iw/zoom)/2+iw*.10*${pan}':y='(ih-ih/zoom)/2':d=1:s=${width}x${height}:fps=${fps},avgblur=sizeX=${blur}:sizeY=1:enable='gt(${entering.replaceAll('ot', 't')}+${leaving.replaceAll('ot', 't')},.1)',setsar=1`
    const output = path.join(path.dirname(input), `whip-${index}.mp4`)
    await run(ffmpeg, ['-y', '-nostdin', '-i', input, '-vf', filter, '-map', '0:v:0', '-map', '0:a:0',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-c:a', 'copy', output])
    paths[index] = output
  }
}

async function mixTransitionSounds(run, ffmpeg, source, sounds, directory, output) {
  const sample = path.join(directory, 'whip.wav')
  try {
    await fs.copyFile(path.join(__dirname, '../dist/film-sfx/whip.wav'), sample)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    await fs.copyFile(path.join(__dirname, '../public/film-sfx/whip.wav'), sample)
  }
  const inputs = sounds.map((_, index) => `[in${index}]`)
  const outputs = sounds.map((_, index) => `[whip${index}]`)
  const filters = [sounds.length === 1 ? '[1:a]anull[in0]' : `[1:a]asplit=${sounds.length}${inputs.join('')}`]
  for (const [index, { time, half }] of sounds.entries()) {
    const rate = Math.round(24000 * .4 / (2 * half))
    const delay = Math.round((time - half) * 48000)
    filters.push(`${inputs[index]}asetrate=${rate},aresample=48000,volume=0.55,adelay=${delay}S${outputs[index]}`)
  }
  filters.push(`[0:a]${outputs.join('')}amix=inputs=${sounds.length + 1}:duration=first:normalize=0,alimiter=limit=0.95:level=0:latency=1[a]`)
  await run(ffmpeg, ['-y', '-nostdin', '-i', source, '-i', sample, '-filter_complex_threads', '1',
    '-filter_complex', filters.join(';'), '-map', '0:v:0', '-map', '[a]',
    '-c:v', 'copy', '-c:a', 'aac', '-movflags', '+faststart', output])
}

module.exports = { transitionWindows, renderTransitions, mixTransitionSounds }
