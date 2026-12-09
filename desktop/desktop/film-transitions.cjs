const fs = require('node:fs/promises')
const path = require('node:path')
const transitionTypes = new Set(['whip', 'dip-black', 'flash', 'zoom', 'blur'])

function transitionWindows(clips, durations, transitions) {
  const byFrom = new Map((transitions || []).map(item => [item.fromClipId, item]))
  const windows = []
  let time = 0
  for (let index = 0; index < clips.length - 1; index++) {
    time += durations[index]
    const left = clips[index], right = clips[index + 1]
    const transition = left.id && byFrom.get(left.id)
    if (!transition || !right.id || transition.toClipId !== right.id) continue
    const { type = 'whip', direction = 'left', duration } = transition
    if (!transitionTypes.has(type) || !['left', 'right'].includes(direction) || !Number.isFinite(duration) || duration < .2 || duration > .8) {
      throw new Error('转场参数无效')
    }
    const half = Math.min(duration, durations[index], durations[index + 1]) / 2
    if (half < .05) continue
    windows.push({ index, time, half, type, sign: direction === 'left' ? 1 : -1, sound: transition.sound ?? type === 'whip' })
  }
  return windows
}

async function renderTransitions(run, ffmpeg, paths, durations, windows, width, height, fps) {
  const incoming = new Map(windows.map(window => [window.index + 1, window]))
  const outgoing = new Map(windows.map(window => [window.index, window]))
  for (const [index, input] of paths.entries()) {
    const enter = incoming.get(index), exit = outgoing.get(index)
    if (!enter && !exit) continue
    const cut = Math.round(durations[index] * fps) / fps
    const strength = (window, starts, type, clock) => {
      if (window?.type !== type) return '0'
      const distance = starts ? clock : `(${cut}-${clock})`
      return `pow(clip(1-${distance}/${window.half},0,1),2)`
    }
    const filters = []
    if ([enter?.type, exit?.type].some(type => type === 'whip' || type === 'zoom')) {
      const arriving = strength(enter, true, 'whip', 'ot')
      const leaving = strength(exit, false, 'whip', 'ot')
      const whip = `${arriving}+${leaving}`
      const push = `.38*${strength(enter, true, 'zoom', 'ot')}+.65*${strength(exit, false, 'zoom', 'ot')}`
      const pan = `(${exit?.sign || 0}*${leaving}-(${enter?.sign || 0}*${arriving}))`
      filters.push(`zoompan=z='1+.28*(${whip})+${push}':x='(iw-iw/zoom)/2+iw*.10*${pan}':y='(ih-ih/zoom)/2':d=1:s=${width}x${height}:fps=${fps}`)
      if (enter?.type === 'whip' || exit?.type === 'whip') {
        filters.push(`avgblur=sizeX=${Math.max(3, Math.round(width * .012))}:sizeY=1:enable='gt(${whip.replaceAll('ot', 't')},.1)'`)
      }
    }
    for (const [starts, window] of [[true, enter], [false, exit]]) {
      if (window?.type !== 'dip-black' && window?.type !== 'flash') continue
      const color = window.type === 'flash' ? 'white' : 'black'
      filters.push(`fade=t=${starts ? 'in' : 'out'}:st=${starts ? 0 : Math.max(0, cut - window.half)}:d=${window.half}:color=${color}`)
    }
    if (enter?.type === 'blur' || exit?.type === 'blur') {
      const blur = clock => `(${strength(enter, true, 'blur', clock)}+${strength(exit, false, 'blur', clock)})`
      filters.push(`split[sharp][soft];[soft]gblur=sigma=${Math.max(3, Math.round(width * .025))}:enable='gt(${blur('t')},.001)'[defocused];[sharp][defocused]blend=all_expr='A+(B-A)*${blur('T')}':enable='gt(${blur('t')},.001)'`)
    }
    filters.push('setsar=1')
    const filter = filters.join(',')
    const output = path.join(path.dirname(input), `transition-${index}.mp4`)
    await run(ffmpeg, ['-y', '-nostdin', '-i', input, '-vf', filter, '-map', '0:v:0', '-map', '0:a:0',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-c:a', 'copy', output])
    paths[index] = output
  }
}

async function addTransitionAudio(args, filters, inputIndex, sounds, directory) {
  const sample = path.join(directory, 'whip.wav')
  try {
    await fs.copyFile(path.join(__dirname, '../dist/film-sfx/whip.wav'), sample)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    await fs.copyFile(path.join(__dirname, '../public/film-sfx/whip.wav'), sample)
  }
  const inputs = sounds.map((_, index) => `[in${index}]`)
  const outputs = sounds.map((_, index) => `[whip${index}]`)
  args.push('-i', sample)
  filters.push(sounds.length === 1 ? `[${inputIndex}:a]anull[in0]` : `[${inputIndex}:a]asplit=${sounds.length}${inputs.join('')}`)
  for (const [index, { time, half }] of sounds.entries()) {
    const rate = Math.round(24000 * .4 / (2 * half))
    const delay = Math.round((time - half) * 48000)
    filters.push(`${inputs[index]}asetrate=${rate},aresample=48000,volume=0.55,adelay=${delay}S${outputs[index]}`)
  }
  return outputs
}

module.exports = { transitionWindows, renderTransitions, addTransitionAudio }
