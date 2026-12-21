const { modelName: localModel } = require('./local-h3.cjs')

// Automatic retries must stay on the original local renderer, including
// after an app restart. An edit labelled LOCAL may still target a paid model.
function canAutoRepair(take, finding) {
  return take.billing_mode === 'LOCAL_H3' && take.model_name === localModel
    && ['break','defect','story'].includes(finding.basis) && Boolean(finding.revision)
}

// The originating card owns the take. Re-check it and the live edit after each
// asynchronous review so a late result cannot undo a manual change.
function reviewConflict(store, video) {
  const gate = video.agent_review
  const shot = store.get(video.segment_id)
  const chat = store.get(gate.chatId)
  const action = chat?.messages.flatMap(m => m.actions || []).find(a => a.id === gate.actionId)
  if (action?.task?.id !== video.id || action.reviewStatus || !shot || shot.episode_id !== video.episode_id
    || (shot.current_video_id || null) !== gate.baseId || shot.updated_at !== gate.changedAt) return '分镜或采用版已改变'
  const source = video.continuity_source
  if (source) {
    const from = store.get(source.segmentId)
    if (!from || from.current_video_id !== source.videoId || from.episode_id !== shot.episode_id
      || from.segment_index >= shot.segment_index || (source.adjacent && from.segment_index + 1 !== shot.segment_index)) return '参考镜头已改变'
  }
  return ''
}

function manualRepairToken(shot) {
  return shot?.current_video_id && shot.current_video_id + '/' + shot.updated_at
}

// A new user request can retry a held take. Recovery only ever uses the bare take ID.
function recheckToken(store, take) {
  if (take?.agent_review?.state !== 'held' || take.status !== 'SUCCEEDED' || !take.output_url
    || take.continuity_review?.status !== 'uncertain' || reviewConflict(store, take)) return
  return 'review/' + take.id + '/' + take.updated_at
}

function heldRepairToken(store, take) {
  const gate = take.agent_review
  if (gate?.state !== 'held' || take.continuity_review?.status !== 'mismatch' || reviewConflict(store, take)) return
  return take.id + '/' + gate.changedAt
}

// Keep a verified same-scene face reference local to this attempt. Cast sheets
// and the saved shot settings remain available for other shots.
function sceneReference(store, action, take, selectedUrl) {
  const source = take.continuity_source
  if (source?.mode !== 'reference' || source.selectedCut || action.videoInputs?.firstFrameUrl) return
  const before = store.get(source.segmentId)
  const shot = store.get(take.segment_id)
  const url = store.get(source.videoId)?.last_frame_url
  if (!url || (selectedUrl && selectedUrl !== url) || !store.mediaForUrl(url)) return
  if (!shot?.scene_key || before?.scene_key !== shot.scene_key || before.current_video_id !== source.videoId
    || !shot.character_ids?.length || !shot.character_ids.every(id => before.character_ids?.includes(id))) return
  return {
    continuity: { ...source, url, seconds: undefined },
    videoInputs: { ...action.videoInputs, useCharacterReferences: false },
  }
}

function repairInput(store, action, token, referenceKey) {
  const videoId = action.task?.id
  const take = videoId && store.get(videoId)
  if (!videoId || action.tool !== 'video' || action.candidateOnly || action.reviewStatus || action.task.kind !== 'video'
    || !take || take.segment_id !== action.segmentId || take.status !== 'SUCCEEDED' || take.production_job_id) return
  const review = take.continuity_review
  const gate = take.agent_review
  const finding = review?.finding || review
  if (finding?.status !== 'mismatch' || !finding.note) return
  let savedPrompt
  if (gate) {
    if (review.status === 'pending') {
      if (token !== videoId || gate.repairOf || action.modelName !== localModel
        || !canAutoRepair(take, finding) || reviewConflict(store, take)) return
    } else if (!token || token !== heldRepairToken(store, take)) return
  } else {
    // An explicit repair on a pre-review card targets the saved shot the user saw.
    const shot = store.get(action.segmentId)
    if (!shot || shot.current_video_id !== videoId || token !== manualRepairToken(shot)) return
    if (shot.video_prompt) savedPrompt = {
      text: shot.video_prompt, promptBefore: shot.video_prompt, framingBefore: shot.framing || '',
    }
  }
  const scene = (referenceKey || finding.useSceneFaces) && sceneReference(store, action, take, referenceKey)
  if (referenceKey && !scene) return
  const instruction = [
    '本次为穿帮返修。保留已确认镜稿的剧情、对白、时长和切点，把下列实拍问题落实为具体可见的正确动作和构图。',
    '上一版观察与建议（现场图优先）', finding.note, finding.revision,
    '接戏时以前镜同场取帧为准，定装图只锁人物身份。非对称配饰按现场正面图的画面侧定位，跨切同轴，人物自身左右与观众左右分开。现场图与建议冲突时，所有段落统一按现场图。',
    '多人接触简化成一次连续动作，只跟随参与接触的手，交代两侧袖口，其他手保持原位。按镜稿把收尾动作单独标出开始时刻、初始画面和停点。',
    scene && '前镜近景是本次人物定装，按画面位置一人一一对应，沿用其中的脸型、眼睛、发饰、服装、受光与质感，分镜图只定环境。切镜前后保持同轴，两人交互固定同一只手，空闲手保持在画外。末段新道具入画前先留出空背景，动作紧凑，收尾动作落实到最后半秒。',
    gate?.preflightFeedback,
  ].filter(Boolean).join('\n')
  return { savedPrompt, scene, plan: {
    ...scene, repairOf: take.id, issue: finding.note, inputRevision: instruction, repairTier: take.request_json?.tier,
  } }
}

async function finishReview({ store, domain, video, result, repairVideo, isClosing }) {
  const gate = video.agent_review
  const current = () => {
    const take = !isClosing() && store.get(video.id)
    return take?.status === 'SUCCEEDED' && take.output_url === video.output_url
      && take.continuity_review?.status === 'pending' ? take : null
  }
  const save = (take, review, state) => store.put('video', {
    ...take, continuity_review: review, agent_review: { ...gate, state },
  }, video.segment_id)
  const hold = (take, reason, preflightFeedback = undefined) => store.put('video', {
    ...take, continuity_review: result, agent_review: { ...gate, state: 'held', reason, preflightFeedback },
  }, video.segment_id)
  const take = current()
  if (!take) return
  const conflict = reviewConflict(store, take)
  if (conflict) return hold(take, conflict)
  if (result.status === 'consistent') {
    return store.transaction(() => {
      const latest = current()
      if (!latest) return
      const changed = reviewConflict(store, latest)
      if (changed) return hold(latest, changed)
      domain.saveSegment(video.segment_id, { currentVideoId: video.id, status: 'READY' })
      return save(latest, result, 'accepted')
    })
  }
  if (result.status !== 'mismatch' || gate.repairOf) return hold(take,
    result.status === 'mismatch' ? '返修未通过，保留原版' : '审片待核对，保留原版')

  if (take.continuity_review.previous || !canAutoRepair(take, result)) return hold(take, '未自动重拍')

  // Keep the finding recoverable until the replacement task is durably attached.
  save(take, { status: 'pending', finding: result }, 'repairing')
  try {
    await repairVideo(gate.chatId, gate.actionId, video.id)
    const latest = current()
    if (latest) {
      const card = store.get(gate.chatId)?.messages.flatMap(m => m.actions || []).find(a => a.id === gate.actionId)
      if (card?.task?.id && card.task.id !== video.id) return save(latest, result, 'replaced')
      return hold(latest, '未能提交返修，保留原版')
    }
  } catch (error) {
    const latest = current()
    if (latest) return hold(latest, error.message, error.shotRevision)
  }
}

module.exports = { finishReview, repairInput, manualRepairToken, heldRepairToken, recheckToken }
