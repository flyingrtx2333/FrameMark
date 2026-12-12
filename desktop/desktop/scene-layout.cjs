const { randomUUID } = require('node:crypto')
const { shotNumbers, shotSceneKey } = require('./shot-numbers.mjs')

// Keep the storyboard's display order, including scenes interleaved by a manual reorder.
function groups(shots) {
  const byKey = new Map()
  for (const shot of shots) {
    const key = shotSceneKey(shot)
    if (!byKey.has(key)) byKey.set(key, [])
    byKey.get(key).push(shot)
  }
  return [...byKey.values()]
}

function sceneRanges(shots, labels) {
  return groups(shots).map(group => ({
    first: labels.get(group[0].id), last: labels.get(group.at(-1).id), location: group[0].location,
  }))
}

function sceneLayout(shots) {
  return shots.map(({ id, scene_key, scene_order }) => ({ id, scene_key, scene_order }))
}

function planSceneLayout(shots, labels, { splitBefore = [], mergeBefore = [] }, normalize) {
  function invalid(message) {
    throw Object.assign(new Error(message), { status: 422 })
  }
  if (!Array.isArray(splitBefore) || !Array.isArray(mergeBefore) || !(splitBefore.length + mergeBefore.length)) {
    invalid('请指定要拆分或并入前场的起始镜号')
  }
  const split = new Set(splitBefore.map(normalize))
  const merge = new Set(mergeBefore.map(normalize))
  const numbers = new Set(labels.values())
  if (split.size + merge.size !== splitBefore.length + mergeBefore.length) invalid('分场镜号重复')
  for (const number of [...split, ...merge]) {
    if (!numbers.has(number)) invalid('找不到镜头 ' + number)
    if (split.has(number) && merge.has(number)) invalid('同一镜头不能同时拆分和合并')
  }

  const scenes = groups(shots)
  const assignments = new Map()
  let key
  for (const [sceneIndex, group] of scenes.entries()) {
    for (const [index, shot] of group.entries()) {
      const number = labels.get(shot.id)
      if (merge.has(number) && (index || !sceneIndex)) invalid('只能从第二场及之后的场首并入前场')
      if (split.has(number) && !index) invalid('镜头 ' + number + ' 已是场首')
      // Existing keys also index workbench scene assets. Only a new boundary needs a new key.
      if (!index && !merge.has(number)) key = shot.scene_key || 'scene-' + randomUUID()
      if (split.has(number)) key = 'scene-' + randomUUID()
      assignments.set(shot.id, key)
    }
  }

  const order = new Map()
  const after = shots.map(({ id }) => {
    const scene_key = assignments.get(id)
    if (!order.has(scene_key)) order.set(scene_key, order.size + 1)
    return { id, scene_key, scene_order: order.get(scene_key) }
  })
  const updated = shotNumbers(after)
  const changes = []
  for (const group of scenes) {
    let range
    for (const { id } of group) {
      const from = labels.get(id), to = updated.get(id)
      if (from === to) continue
      if (!range || range.key !== assignments.get(id)) {
        range = { id, key: assignments.get(id), from, to }
        changes.push(range)
      }
      range.fromEnd = from
      range.toEnd = to
    }
  }
  const span = (first, last) => first === last ? first : first + ' 至 ' + last
  return {
    before: sceneLayout(shots), after, oldCount: scenes.length, newCount: order.size,
    changes: changes.map(({ id, from, to, fromEnd, toEnd }) => ({
      id, from: span(from, fromEnd), to: span(to, toEnd),
    })),
  }
}

module.exports = { sceneRanges, sceneLayout, planSceneLayout }
