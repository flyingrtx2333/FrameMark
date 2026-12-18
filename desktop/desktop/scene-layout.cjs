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

function invalidSceneLayout(message, status = 422) {
  return Object.assign(new Error(message), { status })
}

function buildSceneLayoutFromGroups(shots, rawGroups) {
  if (!Array.isArray(rawGroups) || !rawGroups.length) {
    throw invalidSceneLayout('请至少保留一个场次')
  }
  const existingKeys = new Set(shots.map(shot => shot.scene_key).filter(Boolean))
  const usedKeys = new Set()
  const after = []
  const locations = new Map()
  let cursor = 0

  for (const [groupIndex, rawGroup] of rawGroups.entries()) {
    const ids = Array.isArray(rawGroup?.segmentIds) ? rawGroup.segmentIds : []
    if (!ids.length) throw invalidSceneLayout('每个场次至少包含一个分镜')
    const requestedKey = typeof rawGroup?.sceneKey === 'string' ? rawGroup.sceneKey.trim() : ''
    let scene_key = requestedKey && existingKeys.has(requestedKey) && !usedKeys.has(requestedKey)
      ? requestedKey
      : ''
    if (!scene_key) {
      const firstShot = shots[cursor]
      const fallbackKey = firstShot?.scene_key || ''
      scene_key = fallbackKey && !usedKeys.has(fallbackKey) ? fallbackKey : 'scene-' + randomUUID()
    }
    usedKeys.add(scene_key)
    const nextLocation = typeof rawGroup?.location === 'string' ? rawGroup.location.trim().slice(0, 120) : ''
    for (const id of ids) {
      const expected = shots[cursor]
      if (!expected || expected.id !== id) {
        throw invalidSceneLayout('分镜顺序已变化，请刷新后再编排场次', 409)
      }
      after.push({ id, scene_key, scene_order: groupIndex + 1 })
      if (nextLocation) locations.set(id, nextLocation)
      cursor += 1
    }
  }
  if (cursor !== shots.length) {
    throw invalidSceneLayout('分镜数量已变化，请刷新后再编排场次', 409)
  }
  return { before: sceneLayout(shots), after, locations }
}

function applyEpisodeSceneLayout(domain, store, episodeId, data = {}) {
  const shots = store.list('segment', episodeId).sort((a, b) => a.segment_index - b.segment_index)
  if (!shots.length) throw invalidSceneLayout('当前剧集暂无分镜')

  if (Array.isArray(data.expectedOrder)) {
    const matches = data.expectedOrder.length === shots.length
      && shots.every((shot, index) => shot.id === data.expectedOrder[index])
    if (!matches) throw invalidSceneLayout('分镜顺序已变化，请刷新后再编排场次', 409)
  }

  let before
  let after
  let locations = new Map()

  if (Array.isArray(data.groups)) {
    ({ before, after, locations } = buildSceneLayoutFromGroups(shots, data.groups))
  } else {
    const labels = shotNumbers(shots)
    const idToLabel = new Map(shots.map(shot => [shot.id, labels.get(shot.id)]))
    const resolveTarget = (value) => {
      const text = String(value || '').trim()
      return idToLabel.get(text) || text
    }
    const splitBefore = Array.isArray(data.splitBefore) ? data.splitBefore.map(resolveTarget) : []
    const mergeBefore = Array.isArray(data.mergeBefore) ? data.mergeBefore.map(resolveTarget) : []
    const planned = planSceneLayout(shots, labels, { splitBefore, mergeBefore }, (value) => String(value || '').trim())
    before = planned.before
    after = planned.after
  }

  const layoutChanged = JSON.stringify(before) !== JSON.stringify(after)
  const locationChanged = shots.some(shot => {
    const next = locations.get(shot.id)
    return Boolean(next) && next !== (shot.location || '')
  })

  if (layoutChanged || locationChanged) {
    store.transaction(() => {
      store.put('revision', {
        episode_id: episodeId,
        scope: 'shots',
        label: '调整分场前',
        scene_layout: before,
        data: { segments: shots },
      }, episodeId)
      for (const [index, shot] of shots.entries()) {
        const nextLayout = after[index]
        const nextLocation = locations.get(shot.id)
        const updatedLocation = nextLocation || shot.location
        if (
          shot.scene_key !== nextLayout.scene_key
          || shot.scene_order !== nextLayout.scene_order
          || shot.location !== updatedLocation
        ) {
          store.put('segment', {
            ...shot,
            scene_key: nextLayout.scene_key,
            scene_order: nextLayout.scene_order,
            location: updatedLocation,
          }, episodeId)
        }
      }
    })
  }
  return domain.episode(episodeId)
}

module.exports = { sceneRanges, sceneLayout, planSceneLayout, buildSceneLayoutFromGroups, applyEpisodeSceneLayout }
