// @ts-check
/** @import {EpisodeView, CastMemberRecord, SegmentRecord} from '../types/domain.d.ts' */
/** @typedef {Pick<SegmentRecord, 'id'|'project_id'|'episode_id'|'segment_index'|'duration_seconds'> & { characters:number[] }} PackedShot */
/** @typedef {Pick<EpisodeView, 'id'|'project_id'|'project'|'title'> & {cast?:undefined, styles?:undefined, segments:PackedShot[], character_table:CastMemberRecord[]}} PackedEpisode */
// One cast member can have different looks, portraits and link sources across shots.
// Only share records whose entire wire representation matches.
/** @param {EpisodeView} episode @returns {PackedEpisode} */
export function packEpisode(episode) {
  const indices = new Map()
  /** @type {CastMemberRecord[]} */
  const character_table = []
  const segments = episode.segments.map(shot => ({
    ...shot,
    characters: (shot.characters || []).map(character => {
      const key = JSON.stringify(character)
      if (!indices.has(key)) {
        indices.set(key, character_table.length)
        character_table.push(character)
      }
      return indices.get(key)
    }),
  }))
  return { ...episode, cast: undefined, styles: undefined, segments, character_table }
}

/** @param {PackedEpisode | EpisodeView} payload @returns {EpisodeView} */
export function unpackEpisode(payload) {
  if (!Array.isArray(payload.character_table)) return /** @type {EpisodeView} */ (payload)
  const { character_table, segments, project, ...episode } = /** @type {PackedEpisode} */ (payload)
  // A shot never shares a mutable cast member with the project or another shot.
  const expanded = segments.map(shot => ({
    ...shot, characters:shot.characters.map(index => structuredClone(character_table[index])),
  }))
  return {
    ...episode, project, segments:expanded, cast:structuredClone(project.cast), styles:structuredClone(project.styles),
  }
}
