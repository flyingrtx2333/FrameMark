import { computed, reactive, ref, watch } from 'vue'
import { renderProfiles } from '../../desktop/stage/timeline.mjs'
import { estimateBytes, frameCount, usesHdr } from '../../desktop/stage/delivery.mjs'

export function useStageDelivery({ props, doc, shot, shots, index, sid }) {
  const batchStart = ref(0), batchEnd = ref(0)
  const settings = reactive({
    height: 1080,
    profile: 'standard',
    sampling: 'profile',
    filmFilter: 'default',
    backend: 'cycles',
    rate: '30',
    view: 'AgX',
    master: false,
    passes: ['geometry', 'matte', 'light'],
    samples: renderProfiles.standard.samples,
    device: 'auto',
    adopt: true,
    scope: 'shot',
  })
  const multiShot = computed(() =>
    settings.scope === 'episode'
      ? shots.value.length > 1
      : settings.scope === 'range' && batchEnd.value > batchStart.value,
  )
  const renderShots = computed(() =>
    settings.scope === 'episode'
      ? shots.value
      : settings.scope === 'range'
        ? shots.value.slice(batchStart.value, batchEnd.value + 1)
        : shots.value.slice(index.value, index.value + 1),
  )
  const hasBlur = computed(() =>
    renderShots.value.some((s) => (s.id === sid.value ? shot.value : doc.value?.shots[s.id])?.blur),
  )
  const availableSpace = ref()
  const cinema = reactive({ linear: false, prores: false, lightSampling: 'tree', clamp: 32, from: '', to: '', keepFrom: '', keepTo: '' })
  const caps = computed(() => doc.value?.backends?.find(b => b.id === settings.backend))
  const transport = computed(() => settings.filmFilter === 'transport')
  const hdr = computed(() => usesHdr(settings.filmFilter))
  function applyDrama(event) {
    const samples = Number(event.target.value)
    event.target.value = ''
    if (!samples || hasBlur.value) return
    Object.assign(settings, { height: 1080, rate: '24', profile: 'cinema', filmFilter: 'transport',
      view: 'AgX', sampling: 'varianceGpu', samples })
    Object.assign(cinema, { linear: true, clamp: 32, lightSampling: 'tree' })
  }
  const singleTake = computed(() => settings.scope !== 'frame' && renderShots.value.length === 1 && caps.value?.outputRange)
  const cinemaSettings = computed(() => {
    const video = settings.scope !== 'frame'
    const count = singleTake.value ? frameCount(renderShots.value[0], settings) : 0
    const outputRange = singleTake.value && (cinema.from || cinema.to) ? [(cinema.from || 1)-1, cinema.to || count] : undefined
    const masterRange = singleTake.value && transport.value && settings.master && (cinema.keepFrom || cinema.keepTo)
      ? [cinema.keepFrom ? cinema.keepFrom-1 : outputRange?.[0] ?? 0, cinema.keepTo || outputRange?.[1] || count] : undefined
    return { outputRange, masterRange, adopt: video && settings.adopt && !outputRange,
      masterLayout: transport.value && settings.master ? 'cinema41' : undefined,
      temporalMode: video && hdr.value && cinema.linear ? 'linear' : undefined,
      lightSampling: (hdr.value || (caps.value?.reviewLightSampling && cinema.lightSampling === 'classic')) &&
        caps.value?.lightSampling?.includes(cinema.lightSampling) ? cinema.lightSampling : undefined,
      indirectClamp: hdr.value ? cinema.clamp : undefined, prores: video && hdr.value && cinema.prores }
  })
  const masterBudget = computed(() => {
    const passes = settings.passes.filter((k) => k !== 'motion' || !hasBlur.value)
    const count = settings.scope === 'frame' ? 1 : renderShots.value.reduce((n, s) => n + frameCount(s, {...settings,...cinemaSettings.value}), 0)
    const bytes = estimateBytes({ ...settings, ...cinemaSettings.value, passes }, props.episode.project.aspect_ratio, count)
    return count + ' 帧 · ' + (bytes / 2 ** 30).toFixed(2) + ' GiB'
  })
  watch(multiShot, (multiple) => {
    if (!multiple && settings.device === 'together') settings.device = 'auto'
  })
  watch([() => settings.profile, () => settings.samples, hdr], ([profile, samples, isHdr]) => {
    if (settings.sampling === 'indirect' && !isHdr) settings.sampling = 'profile'
    if (['efficient', 'indirect'].includes(settings.sampling) && (profile === 'draft' || samples < 16)) settings.sampling = 'profile'
  })
  watch([() => settings.filmFilter, () => settings.profile, () => settings.samples], ([filter, profile, samples]) => {
    if (['variance', 'varianceGpu'].includes(settings.sampling) && (filter !== 'transport' || profile === 'draft' || samples < 32))
      settings.sampling = 'profile'
    if (settings.sampling === 'eyes' && (filter !== 'guided' || profile === 'draft' || samples < 24)) settings.sampling = 'profile'
  })

  return { settings, renderShots, hasBlur, availableSpace, cinema, caps, transport, hdr, applyDrama, singleTake, cinemaSettings, masterBudget, batchStart, batchEnd, multiShot }
}
