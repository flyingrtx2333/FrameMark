// A cut can change the cast without changing the set. Ask the director to
// verify a clean location photo alongside the actual take in the same call.
function environmentPlate(previous, store, seenFrames, matchEnvironment = false) {
  const settings = previous?.video_settings_json
  const custom = settings?.custom_reference_asset_id || settings?.customReferenceAssetId
  const candidates = new Set()
  // Episode snapshots can omit the take's references. Read only the selected
  // version and prefer its verified location over later changes to the draft.
  const id = previous?.current_video_id
  if (matchEnvironment && id && id === previous.video?.id) {
    const take = store.get(id, 'video')
    if (take?.segment_id === previous.id) {
      const source = take.continuity_source
      if (source?.locationPhoto) candidates.add(source.url)
      const images = (take.reference_assets_json || []).filter(ref => ref.media_type === 'image')
      for (const purpose of ['scene', 'custom_reference', 'continuity_frame', 'current_frame', 'shot_image']) {
        for (const ref of images) if (ref.purpose === purpose) candidates.add(ref.url)
      }
    }
  }
  const configured = custom && store.get(custom, 'media')
  if (configured) candidates.add(configured.url)
  for (const url of candidates) {
    if (!url || seenFrames.some(item => item.url === url)) continue
    const media = url === configured?.url ? configured : store.mediaForUrl(url)
    if (media?.mime_type?.startsWith('image/')) {
      return { url, label: '前镜候选场景图 · 核对是否为空景且与实拍地点相符' }
    }
  }
}

function chooseContinuity({ plan, samples, seen, reviewFrame, matchTail, plate, castChanges, environment, failure }) {
  const selected = reviewFrame ? (reviewFrame.sample ? samples[0] : null)
    : matchTail ? samples.find(s => s.url) : Number.isInteger(plan?.referenceSample) && samples[plan.referenceSample - 1]
  const content = reviewFrame?.content || plan?.referenceContent
  const fits = content !== 'outgoing' && (!castChanges || content === 'environment')
  const frame = selected && seen.includes(selected.label) && (matchTail || fits) ? selected : null
  if (matchTail && !frame) throw failure('未能核对用于续拍的末帧，请重试', 422)
  if (plate && seen.includes(plate.label) && plan?.useLocationPhoto === true) return plate
  if (environment && (!frame || !['environment', 'returning'].includes(content))) {
    throw failure('前镜没有可用的环境参考，请选择场景图。未提交视频。', 422)
  }
  return frame
}

module.exports = { environmentPlate, chooseContinuity }
