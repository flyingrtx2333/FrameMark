export function shotNumbers(shots) {
  const scenes = new Map()
  return new Map(shots.map(shot => {
    const key = shot.scene_key || shot.scene_order || shot.location
    if (!scenes.has(key)) scenes.set(key, { number: scenes.size + 1, shotCount: 0 })
    const scene = scenes.get(key)
    scene.shotCount += 1
    return [shot.id, `${scene.number}-${scene.shotCount}`]
  }))
}
