<script setup>
import { computed, ref, watch } from 'vue'
import WorkbenchOverlay from '@/components/WorkbenchOverlay.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { shotNumbers, shotSceneKey } from '../../desktop/shot-numbers.mjs'

const props = defineProps({
  segments: { type: Array, required: true },
  previewUrl: { type: Function, required: true },
  busy: { type: Boolean, default: false },
})

const emit = defineEmits(['close', 'apply'])

let nextUid = 1
const makeUid = () => `act-${nextUid++}`

/** @type {import('vue').Ref<Array<{uid:string, sceneKey:string, location:string, segmentIds:string[]}>>} */
const draftGroups = ref([])
const rangeFromIndex = ref(0)
const rangeToIndex = ref(0)

const segmentById = computed(() => new Map(props.segments.map((shot) => [shot.id, shot])))
const originalLabels = computed(() => shotNumbers(props.segments))

function buildInitialGroups(list) {
  const groups = []
  let current = null
  for (const shot of list) {
    const key = String(shotSceneKey(shot) || '')
    if (!current || current.rawKey !== key) {
      current = {
        uid: makeUid(),
        rawKey: key,
        sceneKey: String(shot.scene_key || ''),
        location: String(shot.location || ''),
        segmentIds: [],
      }
      groups.push(current)
    }
    current.segmentIds.push(shot.id)
  }
  return groups.map(({ uid, sceneKey, location, segmentIds }) => ({ uid, sceneKey, location, segmentIds }))
}

function resetDraft() {
  draftGroups.value = buildInitialGroups(props.segments)
  rangeFromIndex.value = 0
  rangeToIndex.value = Math.max(0, props.segments.length - 1)
}

watch(() => props.segments, resetDraft, { immediate: true })

const previewLabels = computed(() => {
  const map = new Map()
  for (const [groupIndex, group] of draftGroups.value.entries()) {
    for (const [shotIndex, id] of group.segmentIds.entries()) {
      map.set(id, `${groupIndex + 1}-${shotIndex + 1}`)
    }
  }
  return map
})

const shotChoices = computed(() => props.segments.map((shot, index) => ({
  index,
  id: shot.id,
  label: previewLabels.value.get(shot.id) || originalLabels.value.get(shot.id) || String(index + 1),
  original: originalLabels.value.get(shot.id) || String(index + 1),
})))

const hasLayoutChanges = computed(() => {
  const initial = buildInitialGroups(props.segments)
  if (initial.length !== draftGroups.value.length) return true
  return draftGroups.value.some((group, index) => {
    const orig = initial[index]
    if (!orig) return true
    if (group.segmentIds.length !== orig.segmentIds.length) return true
    if (group.segmentIds.some((id, i) => id !== orig.segmentIds[i])) return true
    return group.location.trim() !== orig.location.trim()
  })
})

const changeHighlights = computed(() => {
  const changes = []
  let range = null
  for (const [groupIndex, group] of draftGroups.value.entries()) {
    for (const id of group.segmentIds) {
      const from = originalLabels.value.get(id)
      const to = previewLabels.value.get(id)
      if (!from || !to || from === to) {
        range = null
        continue
      }
      if (!range || range.groupIndex !== groupIndex) {
        range = { groupIndex, fromStart: from, fromEnd: from, toStart: to, toEnd: to }
        changes.push(range)
      } else {
        range.fromEnd = from
        range.toEnd = to
      }
    }
  }
  const span = (a, b) => (a === b ? a : `${a}–${b}`)
  return changes.slice(0, 3).map((item) => `${span(item.fromStart, item.fromEnd)} → ${span(item.toStart, item.toEnd)}`)
})

const canIsolateRange = computed(() => {
  const total = props.segments.length
  if (total < 2) return false
  const from = Math.min(rangeFromIndex.value, rangeToIndex.value)
  const to = Math.max(rangeFromIndex.value, rangeToIndex.value)
  if (from === 0 && to === total - 1 && draftGroups.value.length === 1) return false
  const selectedIds = props.segments.slice(from, to + 1).map((shot) => shot.id)
  const alreadyExactGroup = draftGroups.value.some((group) => (
    group.segmentIds.length === selectedIds.length
    && group.segmentIds.every((id, idx) => id === selectedIds[idx])
  ))
  return !alreadyExactGroup
})

function onRangeFromChange(next) {
  rangeFromIndex.value = next
  if (rangeToIndex.value < next) rangeToIndex.value = next
}

function onRangeToChange(next) {
  rangeToIndex.value = next
  if (rangeFromIndex.value > next) rangeFromIndex.value = next
}

function splitAt(groupIndex, shotIndex) {
  const group = draftGroups.value[groupIndex]
  if (!group || shotIndex <= 0 || shotIndex >= group.segmentIds.length) return
  const head = { ...group, segmentIds: group.segmentIds.slice(0, shotIndex) }
  const tail = {
    uid: makeUid(),
    sceneKey: '',
    location: group.location,
    segmentIds: group.segmentIds.slice(shotIndex),
  }
  const next = [...draftGroups.value]
  next.splice(groupIndex, 1, head, tail)
  draftGroups.value = next
}

function mergeWithPrevious(groupIndex) {
  if (groupIndex <= 0 || groupIndex >= draftGroups.value.length) return
  const prev = draftGroups.value[groupIndex - 1]
  const curr = draftGroups.value[groupIndex]
  const merged = {
    ...prev,
    segmentIds: [...prev.segmentIds, ...curr.segmentIds],
  }
  const next = [...draftGroups.value]
  next.splice(groupIndex - 1, 2, merged)
  draftGroups.value = next
}

function isolateSelectedRange() {
  const from = Math.max(0, Math.min(rangeFromIndex.value, rangeToIndex.value))
  const to = Math.min(props.segments.length - 1, Math.max(rangeFromIndex.value, rangeToIndex.value))
  if (from > to) return

  const beforeIds = new Set(props.segments.slice(0, from).map((s) => s.id))
  const midIds = props.segments.slice(from, to + 1).map((s) => s.id)
  const afterIds = new Set(props.segments.slice(to + 1).map((s) => s.id))

  const next = []
  let insertedMid = false
  for (const group of draftGroups.value) {
    const left = group.segmentIds.filter((id) => beforeIds.has(id))
    const right = group.segmentIds.filter((id) => afterIds.has(id))
    const touchesMid = group.segmentIds.some((id) => !beforeIds.has(id) && !afterIds.has(id))

    if (left.length) {
      next.push({ ...group, segmentIds: left })
    }
    if (touchesMid && !insertedMid) {
      const firstShot = segmentById.value.get(midIds[0])
      const reuseKey = !left.length && !right.length ? group.sceneKey : (!left.length && from === 0 ? group.sceneKey : '')
      next.push({
        uid: makeUid(),
        sceneKey: reuseKey,
        location: group.location || String(firstShot?.location || ''),
        segmentIds: midIds,
      })
      insertedMid = true
    }
    if (right.length) {
      next.push({
        uid: left.length || touchesMid ? makeUid() : group.uid,
        sceneKey: left.length || touchesMid ? '' : group.sceneKey,
        location: group.location,
        segmentIds: right,
      })
    }
  }
  draftGroups.value = next
}

function submit() {
  if (!hasLayoutChanges.value || props.busy) return
  emit('apply', {
    groups: draftGroups.value.map((group) => ({
      sceneKey: group.sceneKey || undefined,
      location: group.location.trim() || undefined,
      segmentIds: group.segmentIds,
    })),
  })
}
</script>

<template>
  <WorkbenchOverlay title="编排场次" width="900px" kind="scene-organizer" :busy="busy" @close="$emit('close')">
    <div class="scene-organizer">
      <div v-if="segments.length > 1" class="scene-organizer__quickbar">
        <span class="scene-organizer__quicklabel">快速独立成幕</span>
        <div class="scene-organizer__range">
          <select aria-label="起始分镜" :value="rangeFromIndex" :disabled="busy"
            @change="onRangeFromChange(Number($event.target.value))">
            <option v-for="item in shotChoices" :key="item.id" :value="item.index">分镜 {{ item.label }}</option>
          </select>
          <i>至</i>
          <select aria-label="结束分镜" :value="rangeToIndex" :disabled="busy"
            @change="onRangeToChange(Number($event.target.value))">
            <option v-for="item in shotChoices" :key="item.id" :value="item.index">分镜 {{ item.label }}</option>
          </select>
          <button type="button" :disabled="busy || !canIsolateRange" @click="isolateSelectedRange">
            <WorkbenchIcon name="scissors" />独立成幕
          </button>
        </div>
      </div>

      <div class="scene-organizer__list">
        <section v-for="(group, groupIndex) in draftGroups" :key="group.uid" class="scene-organizer__act">
          <header class="scene-organizer__act-head">
            <span class="scene-organizer__act-badge">第 {{ groupIndex + 1 }} 幕</span>
            <input
              v-model="group.location"
              class="scene-organizer__act-name"
              type="text"
              maxlength="120"
              :disabled="busy"
              :aria-label="`第 ${groupIndex + 1} 幕场次名称`"
              placeholder="输入场次地点或幕名（可选）"
            />
            <span class="scene-organizer__act-count">{{ group.segmentIds.length }} 镜</span>
            <button
              v-if="groupIndex > 0"
              type="button"
              class="scene-organizer__merge"
              :disabled="busy"
              @click="mergeWithPrevious(groupIndex)"
            >
              <WorkbenchIcon name="link" />并入上一幕
            </button>
          </header>

          <div class="scene-organizer__shots">
            <template v-for="(shotId, shotIndex) in group.segmentIds" :key="shotId">
              <button
                v-if="shotIndex > 0"
                type="button"
                class="scene-organizer__cut"
                :disabled="busy"
                :title="`从分镜 ${previewLabels.get(shotId)} 拆分为新一幕`"
                :aria-label="`从分镜 ${previewLabels.get(shotId)} 拆分为新一幕`"
                @click="splitAt(groupIndex, shotIndex)"
              >
                <WorkbenchIcon name="scissors" />
              </button>
              <div class="scene-organizer__shot">
                <div class="scene-organizer__thumb">
                  <img v-if="previewUrl(segmentById.get(shotId))" :src="previewUrl(segmentById.get(shotId))" alt="" loading="lazy" />
                  <WorkbenchIcon v-else name="image" />
                </div>
                <div class="scene-organizer__shot-meta">
                  <strong>{{ previewLabels.get(shotId) }}</strong>
                  <small v-if="originalLabels.get(shotId) !== previewLabels.get(shotId)">
                    原 {{ originalLabels.get(shotId) }}
                  </small>
                </div>
              </div>
            </template>
          </div>
        </section>
      </div>
    </div>

    <template #footer>
      <span class="scene-organizer__summary">
        <template v-if="changeHighlights.length">
          共 {{ draftGroups.length }} 幕 · {{ changeHighlights.join('，') }}
        </template>
        <template v-else-if="hasLayoutChanges">
          共 {{ draftGroups.length }} 幕 · 已更新场次名称
        </template>
        <template v-else>
          共 {{ draftGroups.length }} 幕 · 点镜头间隙可切分，或上方选范围独立成幕
        </template>
      </span>
      <button v-if="hasLayoutChanges" type="button" :disabled="busy" @click="resetDraft">重置</button>
      <button type="button" :disabled="busy" @click="$emit('close')">取消</button>
      <button type="button" class="primary" :disabled="busy || !hasLayoutChanges" @click="submit">
        {{ busy ? '正在应用…' : '应用分场' }}
      </button>
    </template>
  </WorkbenchOverlay>
</template>
