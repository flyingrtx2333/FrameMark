export function bypassedFilmShotIds(shots) {
  return new Set(shots.filter(shot => shot.film_bypassed === true).map(shot => shot.id))
}

export function filmBypassKey(shots) {
  return [...bypassedFilmShotIds(shots)].sort().join(',')
}

export function isFilmClipIncluded(clip, bypassed) {
  return !bypassed.has(clip.segmentId) || Boolean(clip.mediaId || clip.exportId)
}
