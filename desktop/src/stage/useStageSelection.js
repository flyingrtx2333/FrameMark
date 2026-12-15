import { at, upsertKey } from '../../desktop/stage/timeline.mjs'

export function useStageSelection({
  shot,
  selected,
  frame,
  node,
  pose,
  animated,
  selectedKey,
  auto,
  clone,
  getView,
  commit,
}) {
  function select(id, multi = false) {
    selected.value = !id
      ? []
      : multi
        ? selected.value.includes(id)
          ? selected.value.filter((v) => v !== id)
          : [...selected.value, id]
        : [id]
    getView()?.select(selected.value)
  }

  function edit(patch, move = false) {
    const n = node.value
    if (!n || n.locked) return
    const group = move ? shot.value.nodes.filter((o) => selected.value.includes(o.id) && !o.locked) : [n]
    const previous = at(n, frame.value)
    for (const obj of group) {
      const sample = at(obj, frame.value),
        keys = {}
      for (const [field, value] of Object.entries(patch)) {
        const v =
          obj !== n && Array.isArray(value) && sample[field]
            ? value.map((x, i) => sample[field][i] + x - previous[field][i])
            : value
        if (field === 's') for (let i = 0; i < v.length; i++) v[i] = Math.max(0.0001, v[i])
        if (
          animated.includes(field) &&
          obj[field] != null &&
          (auto.value || obj.keys?.some((k) => k[field] !== undefined))
        ) {
          if (frame.value > 0 && !obj.keys?.some((k) => k[field] !== undefined))
            upsertKey(obj, 0, { [field]: obj[field] }, selectedKey.value)
          keys[field] = v
        } else obj[field] = v
      }
      if (Object.keys(keys).length) upsertKey(obj, frame.value, keys, selectedKey.value)
    }
    commit('调整' + n.name)
  }

  function movePin(i, p) {
    const track = node.value?.ik?.[i]
    if (!track || node.value.locked) return
    upsertKey(track, frame.value, { p }, selectedKey.value)
    commit('定位关键帧')
  }

  function addKey() {
    const n = node.value
    if (!n || n.locked) return
    const values = Object.fromEntries(
      animated.filter((key) => pose.value[key] != null).map((key) => [key, clone(pose.value[key])]),
    )
    upsertKey(n, frame.value, values, selectedKey.value)
    commit('关键帧')
  }

  function useCamera() {
    if (node.value?.kind !== 'camera') return
    const s = shot.value
    s.cuts = s.cuts.filter((k) => k.f !== frame.value)
    if (!frame.value) s.camera = node.value.id
    else s.cuts.push({ f: frame.value, id: node.value.id })
    s.cuts.sort((a, b) => a.f - b.f)
    commit('机位切换')
  }

  return { select, edit, movePin, addKey, useCamera }
}
