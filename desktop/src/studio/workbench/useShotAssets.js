// @ts-check
/** @import * as W from './types' */
/** @import {SegmentRecord} from '../../../shared/types/domain' */
import { computed } from 'vue'
import { shotNumbers } from '../../../desktop/shot-numbers.mjs'

/** @param {W.Session} session @param {W.DocumentActions['persist']} persist
 * @param {W.DocumentActions['persistAppearances']} persistAppearances */
export function useShotAssets({ state, context, guard }, persist, persistAppearances) {
  const props = computed(() => state.data.props || [])
  const cast = computed(() => context.episode()?.cast || [])
  const shots = computed(() => context.episode()?.segments || [])
  const shotLabels = computed(() => shotNumbers(shots.value))

  /** @param {SegmentRecord} shot */
  function shotLabel(shot) {
    return shotLabels.value.get(shot.id) || `${shot.scene_order || 1}-${shot.segment_index || 1}`
  }

  /** @param {SegmentRecord} shot */
  function propRefs(shot) {
    const ids = state.data.shotAssets?.[shot?.id]?.props || []
    return props.value.filter(item => ids.includes(item.id))
  }

  /** @param {SegmentRecord} shot @param {W.Prop} prop */
  async function toggleProp(shot, prop) {
    await guard(async () => {
      const { data } = state
      const refs = data.shotAssets?.[shot.id], ids = refs?.props || []
      const next = ids.includes(prop.id) ? ids.filter(id => id !== prop.id) : [...ids, prop.id]
      await persist({ ...data, shotAssets:{ ...data.shotAssets, [shot.id]:{ ...refs, props:next } } })
    })
  }

  /** @param {W.Asset} asset */
  function openVoice(asset) {
    state.asset = asset
    state.voiceTab = 'library'
    state.modal = 'voice'
    state.voiceSelection = state.data.voices?.[asset.id] || null
  }

  async function saveVoice() {
    await guard(async () => {
      const { data } = state
      await persist({ ...data, voices:{ ...data.voices, [state.asset.id]:state.voiceSelection } })
      state.modal = ''
      context.notice('角色音色已保存')
    })
  }

  function openAppearances() {
    state.appearanceSelection = shots.value.filter(item => item.characters?.some(c => c.id === state.asset.id)).map(item => item.id)
    state.modal = 'appearances'
  }

  /** @param {string[]} ids @param {boolean} selected */
  function toggleAppearances(ids, selected) {
    const values = new Set(state.appearanceSelection)
    ids.forEach(id => selected ? values.add(id) : values.delete(id))
    state.appearanceSelection = [...values]
  }

  async function saveAppearances() {
    await guard(async () => {
      await persistAppearances(state.asset.id, state.appearanceSelection)
      await context.refreshCast(state.asset.id,state.appearanceSelection)
      state.modal = 'asset'
      context.notice('出镜场次已保存')
    })
  }

  return { props, cast, shotLabel, propRefs, toggleProp, openVoice, saveVoice,
    openAppearances, toggleAppearances, saveAppearances }
}
