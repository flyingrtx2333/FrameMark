const fs = require('node:fs/promises')
const path = require('node:path')
const transitionTypes = new Set(['whip', 'dip-black', 'flash', 'glow-flash', 'zoom', 'blur', 'dissolve', 'match-cut'])

function transitionWindows(clips, durations, transitions) {
  const windows = []
  let time = 0
  for (let index = 0; index < clips.length - 1; index++) {
    time += durations[index]
    const left = clips[index], right = clips[index + 1]
    if (!left.id || !right.id) continue
    const transition = transitions?.find(item => item.fromClipId === left.id && item.toClipId === right.id)
    if (!transition) continue
    const { type = 'whip', direction = 'left', duration } = transition
    if (!transitionTypes.has(type) || !['left', 'right'].includes(direction) || !Number.isFinite(duration) || (type === 'match-cut' ? duration !== 0 : duration < .2 || duration > 1)) {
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
    if (![enter, exit].some(window => window && window.type !== 'dissolve')) continue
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
      if (!['dip-black', 'flash', 'glow-flash'].includes(window?.type)) continue
      const color = window.type === 'dip-black' ? 'black' : 'white'
      filters.push(`fade=t=${starts ? 'in' : 'out'}:st=${starts ? 0 : Math.max(0, cut - window.half)}:d=${window.half}:color=${color}`)
    }
    for (const [type, radius] of [['blur', .025], ['glow-flash', .012]]) {
      if (enter?.type !== type && exit?.type !== type) continue
      const blur = clock => `(${strength(enter, true, type, clock)}+${strength(exit, false, type, clock)})`
      filters.push(`split[sharp][soft];[soft]gblur=sigma=${Math.max(3, Math.round(width * radius))}:enable='gt(${blur('t')},.001)'[defocused];[sharp][defocused]blend=all_expr='A+(B-A)*${blur('T')}':enable='gt(${blur('t')},.001)'`)
    }
    filters.push('setsar=1')
    const filter = filters.join(',')
    const output = path.join(path.dirname(input), `transition-${index}.mp4`)
    await run(ffmpeg, ['-y', '-nostdin', '-i', input, '-vf', filter, '-map', '0:v:0', '-map', '0:a:0',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-c:a', 'copy', output])
    paths[index] = output
  }
  // Blend neighboring edge frames without shortening the timeline or shifting audio.
  const sources = [...paths]
  for (const [index, input] of sources.entries()) {
    const enter = incoming.get(index), exit = outgoing.get(index)
    const edges = [[enter, index - 1, true], [exit, index + 1, false]].filter(([window]) => window?.type === 'dissolve')
    if (!edges.length) continue
    const args = ['-y', '-nostdin', '-i', input]
    const filters = []
    let base = '[0:v]'
    for (const [edgeIndex, [window, neighbor, starts]] of edges.entries()) {
      const sourceTime = starts ? Math.max(0, durations[neighbor] - 1 / fps) : 0
      args.push('-ss', String(sourceTime), '-i', sources[neighbor])
      const label = `[edge${edgeIndex}]`, output = `[mix${edgeIndex}]`
      filters.push(`[${edgeIndex + 1}:v]trim=end_frame=1,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${durations[index]}${label}`)
      const weight = starts ? `clip((${window.half}-T)/${2 * window.half},0,.5)`
        : `clip((T-${durations[index] - window.half})/${2 * window.half},0,.5)`
      filters.push(`${base}${label}blend=all_expr='A*(1-${weight})+B*${weight}':shortest=1${output}`)
      base = output
    }
    const output = path.join(path.dirname(input), `dissolve-${index}.mp4`)
    await run(ffmpeg, [...args, '-filter_complex_threads', '1', '-filter_complex', filters.join(';'), '-map', base, '-map', '0:a:0',
      '-t', String(durations[index]), '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-c:a', 'copy', output])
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
