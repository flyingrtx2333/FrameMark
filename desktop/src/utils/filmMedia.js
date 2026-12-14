import { filmSourceDuration } from './filmTimeline.js'

export const blackFilmMedia = { id: 'black', kind: 'color', name: '纯黑', duration: 2 }

export function filmShotPlaceholder(clip, shot, label) {
  if (!clip?.segmentId || clip.mediaId || clip.exportId || (clip.kind || 'video') !== 'video' || shot?.video?.output_url) return null
  if (!shot) return { kind: 'placeholder', name: '素材缺失', duration: 900 }
  const prompt = [shot.video_prompt, shot.action_text, shot.description, shot.script_text]
    .find(text => typeof text === 'string' && text.trim())
  return { kind: 'placeholder', name: `镜头 ${label(shot)} · 待生成`, duration: 900, prompt: prompt?.trim() || '暂无分镜提示词' }
}

export function filmShotMedia(shots, label, duration = filmSourceDuration, poster = shot => shot.frame_url) {
  const items = []
  for (const shot of shots) {
    if (shot.film_bypassed) continue
    const number = label(shot)
    if (shot.video?.output_url) items.push({
      id: 'segment:' + shot.id, segmentId: shot.id, kind: 'video', name: '镜头 ' + number,
      url: shot.video.output_url, poster: poster(shot), duration: duration(shot),
      ...(shot.video.stage_master && { stage_master: shot.video.stage_master }),
    })
    if (shot.frame_url) items.push({
      id: 'frame:' + shot.id, segmentId: shot.id, kind: 'image', name: '分镜图 ' + number,
      url: shot.frame_url, duration: 3,
    })
  }
  return items
}

export function filmMediaKey(clip) {
  if (clip.kind === 'color') return blackFilmMedia.id
  return clip.mediaId || clip.exportId || (clip.kind === 'image' ? 'frame:' : 'segment:') + clip.segmentId
}

export function createFilmClip(item, seconds = item.duration) {
  const link = item.kind === 'color' ? {} : item.exportId ? { exportId: item.exportId }
    : item.segmentId ? { segmentId: item.segmentId } : { mediaId: item.mediaId || item.id }
  return {
    id: crypto.randomUUID(), ...link, kind: item.kind,
    start: 0, end: Number(seconds || 5), speed: 1, volume: 1, muted: item.kind !== 'video',
  }
}
