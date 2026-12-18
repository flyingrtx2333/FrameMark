import { filmFilterGraph, readFilmFilter } from './film-filter.mjs'
import { activePost, readPost } from './film-post.mjs'

export const filmLookPresets = [
  { id: 'original', label: '原画', value: {} },
  { id: 'memory', label: '暖色回忆', value: { warmth: .3, glow: .18, vignette: .2, grain: .08, frame: 'source' } },
  { id: 'photo', label: '老照片回忆', value: { warmth: .35, glow: .12, vignette: .3, grain: .15, frame: '4:3' } },
  { id: 'cinema', label: '宽银幕现实', value: { frame: '2.39:1' } },
]

export function filmLook(value = {}) {
  const level = key => Math.max(0, Math.min(1, Number(value?.[key]) || 0))
  return { warmth: level('warmth'), glow: level('glow'), vignette: level('vignette'), grain: level('grain'),
    frame: ['4:3', '2.39:1'].includes(value?.frame) ? value.frame : 'source' }
}

export function filmLookInsets(value, width, height) {
  const { frame } = filmLook(value)
  const ratio = frame === '4:3' ? 4 / 3 : frame === '2.39:1' ? 2.39 : width / height
  return { x: Math.max(0, (width - height * ratio) / 2), y: Math.max(0, (height - width / ratio) / 2) }
}

export function filmLookCss(value, filterId) {
  const look = filmLook(value)
  const grade = filterId && readFilmFilter(value?.filter)?.strength ? `url(#${filterId}) ` : ''
  const post = filterId && activePost(readPost(value?.post)) ? `url(#${filterId}-post) ` : ''
  const layer=value?.layer && filterId ? `url(#${filterId}-adjust)` : ''
  return post + grade + `sepia(${look.warmth * .55}) saturate(${1 - look.warmth * .12}) brightness(${1 + look.glow * .08}) ${layer}`
}

// Applied to each normalized clip before transitions, captions and soundtrack.
export function filmLookFilters(value, width, height, start = 0, speed = 1) {
  const look = filmLook(value), filters = filmFilterGraph(value?.filter, width, start, speed)
  if (look.warmth) filters.push(`colorchannelmixer=rr=${1 + look.warmth * .08}:rg=${look.warmth * .04}:bb=${1 - look.warmth * .18}:bg=${look.warmth * .05}`)
  if (look.glow) filters.push(`split[lookSharp][lookSoft];[lookSoft]gblur=sigma=${Math.max(1, width * .008)}[lookBloom];[lookSharp][lookBloom]blend=all_expr='A+(255-A)*B/255*${look.glow * .35}'`)
  if (look.vignette) filters.push(`vignette=angle=${look.vignette * .65}:eval=init`)
  if (look.grain) filters.push(`noise=alls=${look.grain * 12}:allf=t+u:all_seed=23`)
  const { x, y } = filmLookInsets(look, width, height)
  if (x >= 1) filters.push(`drawbox=x=0:y=0:w=${Math.round(x)}:h=ih:color=black:t=fill`, `drawbox=x=iw-${Math.round(x)}:y=0:w=${Math.round(x)}:h=ih:color=black:t=fill`)
  if (y >= 1) filters.push(`drawbox=x=0:y=0:w=iw:h=${Math.round(y)}:color=black:t=fill`, `drawbox=x=0:y=ih-${Math.round(y)}:w=iw:h=${Math.round(y)}:color=black:t=fill`)
  return filters
}
