// One cast member can have different looks, portraits and link sources across shots.
// Only share records whose entire wire representation matches.
export function packEpisode(episode) {
  const indices = new Map()
  const character_table = []
  const segments = episode.segments.map(shot => ({
    ...shot,
    characters: shot.characters.map(character => {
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

export function unpackEpisode(payload) {
  if (!Array.isArray(payload.character_table)) return payload
  const { character_table, ...episode } = payload
  // Editing one shot must not change other shots or the project's cast.
  for (const shot of episode.segments) {
    shot.characters = shot.characters.map(index => structuredClone(character_table[index]))
  }
  episode.cast = structuredClone(episode.project.cast)
  episode.styles = structuredClone(episode.project.styles)
  return episode
}
