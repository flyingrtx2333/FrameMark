export function bypassedFilmShotIds(shots) {
  return new Set(shots.filter(shot => shot.film_bypassed === true).map(shot => shot.id))
}

export function filmBypassKey(shots) {
  return [...bypassedFilmShotIds(shots)].sort().join(',')
}

export function isFilmClipIncluded(clip, bypassed) {
  return !bypassed.has(clip.segmentId) || Boolean(clip.mediaId || clip.exportId)
}

/**
 * Filter timeline clips to a scene's segment set while keeping non-shot inserts
 * (black frames, media clips, referenced exports) attached to the preceding shot,
 * or the first following shot when placed at the very beginning of the timeline.
 *
 * @template {{ segmentId?: string, segment?: { id?: string } }} TClip
 * @param {TClip[]} clips
 * @param {Set<string>} visibleSegmentIds
 * @returns {TClip[]}
 */
export function filterFilmClipsBySegments(clips, visibleSegmentIds) {
  if (!Array.isArray(clips) || !clips.length) return []
  const shotIdOf = (clip) => clip?.segmentId || clip?.segment?.id || ''
  const firstShotId = clips.map(shotIdOf).find(Boolean) || ''
  if (!firstShotId) return clips

  let lastShotId = ''
  return clips.filter((clip) => {
    const shotId = shotIdOf(clip)
    if (shotId) {
      lastShotId = shotId
      return visibleSegmentIds.has(shotId)
    }
    const ownerId = lastShotId || firstShotId
    return visibleSegmentIds.has(ownerId)
  })
}
