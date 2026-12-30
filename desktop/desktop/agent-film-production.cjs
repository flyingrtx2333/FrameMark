const { setTimeout: delay } = require('node:timers/promises')
const { shotNumbers } = require('./shot-numbers.mjs')
const { bypassedFilmShotIds, filmBypassKey } = require('./film-shot-participation.mjs')
const { readStoredShotDialogue, shotPromptDialogue } = require('./shot-prompt.cjs')
const { shotVideoInputs } = require('./creative-agent/tools.cjs')

const active = new Set(['PENDING','RUNNING'])
const videoPending = new Set(['PENDING','SUBMITTING','SUBMITTED','QUEUED','RUNNING'])
const sourceOf = shot => shot.video_prompt || shot.description || ''
const usable = video => Boolean(video?.output_url && ['SUCCEEDED','STALE'].includes(video.status))
function sameScene(from, to) {
  if (!from || !to || to.independent_opening) return false
  const scene = from.scene_key || from.scene_order || from.location
  return Boolean(scene && scene === (to.scene_key || to.scene_order || to.location))
}
function canCarryFrame(from, to, row) {
  if (!sameScene(from,to) || !row || row.keep || row.pickup || row.arrivalSource) return false
  const inputs = shotVideoInputs(to)
  return !(inputs.firstFrameUrl || inputs.previousFrameAssetIds?.length || inputs.videoReferenceAssetId
    || inputs.customReferenceAssetId || inputs.shotImageReferenceIds?.length || to.scene?.reference_url
    || (to.frame_url && inputs.useCurrentFrame !== false))
}
function cutCandidate(attempt) {
  const review = attempt.review
  if (review?.verdict !== 'retake' || attempt.cutReview || ['speech','both'].includes(review.issue)) return false
  const appearance = review.appearance
  return appearance?.verdict === 'accept' || (appearance?.location?.status === 'mismatch'
    && appearance.characters.every(person => person.status === 'match'))
}

function hasCutCandidate(job) {
  const row = job.production_shots?.find(row => !row.accepted)
  return Boolean(row && row.attempts.length > job.payload_json.production.maxRetakes && row.attempts.some(cutCandidate))
}

function filmReviewStop(row) {
  return '镜头 ' + row.number + ' 未通过审片' + (row.initial ? '，已保留原版。' : '，未采用。')
}

// Only a saved edit against the still-selected take needs a fresh capture.
// A later version selection supersedes it, even if that version was cut locally.
function filmContinuation(episode, labels, actions) {
  const shots = episode?.segments
  if (!shots?.some(s => usable(s.video))) return
  const applied = new Map()
  for (const a of actions) {
    if (a.status !== 'DONE' || a.episodeId !== episode.id) continue
    if (a.tool === 'apply_shot_prompt') applied.set(a.segmentId,a)
    if (a.tool === 'remove_shots') for (const draft of a.drafts || []) applied.set(draft.id,draft)
  }
  const changed = shots.filter(s => {
    const edit = applied.get(s.id)
    const before = edit?.rollback?.segment
    return usable(s.video) && edit && edit.text === s.video_prompt && edit.text !== edit.promptBefore
      && (!before || before.current_video_id === s.current_video_id)
      && (edit.initial === undefined || edit.initial === s.current_video_id)
      && (s.video.source_prompt !== s.video_prompt || s.video.duration_seconds !== s.duration_seconds)
  }).map(s => labels.get(s.id))
  const byScene = {}
  let from
  for (const shot of shots) {
    const number = labels.get(shot.id)
    const scene = byScene[number.split('-')[0]] ||= {}
    scene.end = number
    if (!usable(shot.video) || changed.includes(number)) {
      from ||= number
      scene.from ||= number
    }
  }
  return from ? {from,changed,byScene} : {keepAll:true,byScene}
}

function productionRange(raw, episode, labels, continuation) {
  const all = episode.segments
  let shots
  if (raw.scope === 'episode' && (raw.scene != null || raw.firstShot || raw.lastShot)) {
    throw Object.assign(new Error('整集与局部制作范围冲突，未提交'),{status:422})
  }
  if (raw.scope === 'episode') shots = all
  else if (raw.scope === 'scene' && Number.isInteger(raw.scene) && raw.scene > 0) {
    shots = all.filter(shot => labels.get(shot.id).split('-')[0] === String(raw.scene))
  } else if (raw.scope === 'range') {
    const first = all.findIndex(shot => labels.get(shot.id) === raw.firstShot)
    const last = all.findIndex(shot => labels.get(shot.id) === raw.lastShot)
    if (first >= 0 && last >= first) shots = all.slice(first,last + 1)
  }
  if (!shots?.length) throw Object.assign(new Error('请指定要制作的场次、整集或连续镜头范围'),{status:422})
  if (shots.length > 200) throw Object.assign(new Error('单次成片最多支持 200 镜'),{status:422})
  const resume = raw.scope === 'episode' && raw.rework !== true && continuation
  const requested = raw.reviewFrom ? shots.findIndex(s => labels.get(s.id) === raw.reviewFrom) : 0
  if (requested < 0) throw Object.assign(new Error('开始审片的镜头不在制作范围内'),{status:422})
  const pending = resume?.from ? shots.findIndex(s => labels.get(s.id) === resume.from) : 0
  const reviewFrom = resume?.keepAll && !raw.reviewFrom ? shots.length : Math.max(requested,pending)
  const kept = new Set(shots.slice(0,reviewFrom))
  for (const s of kept) {
    if (!usable(s.video)) throw Object.assign(new Error('镜头 ' + labels.get(s.id) + ' 没有可沿用的视频'),{status:422})
  }
  // A scene has its own boundaries, independent of unfinished shots in other scenes.
  if (raw.scope === 'scene' && !raw.rework && !raw.reviewFrom) {
    const edits = new Set(raw.shotEdits?.map(edit => edit.shot))
    for (const shot of shots) {
      const number = labels.get(shot.id)
      if (usable(shot.video) && !edits.has(number) && !continuation?.changed?.includes(number)) kept.add(shot)
    }
  }
  const edits = new Map()
  for (const edit of raw.shotEdits || []) {
    const shot = shots.find(s=>labels.get(s.id)===edit.shot)
    if (kept.has(shot) || (resume && shot)) continue
    if (!shot || edits.has(shot.id) || typeof edit.prompt!=='string' || !edit.prompt.trim() || edit.prompt.length>6000
      || !Number.isInteger(edit.duration) || edit.duration < 1 || edit.duration > 60) throw Object.assign(new Error('分镜改稿或目标时长无效'),{status:422})
    if (edit.version != null && (!Number.isInteger(edit.version) || edit.version<1)) throw Object.assign(new Error('已有成片版本号无效'),{status:422})
    if (!raw.changeDialogue) {
      const names = readStoredShotDialogue(shot.dialogue).map(d => d.speaker)
      const read = prompt => shotPromptDialogue(prompt,episode.cast,names)
      if (JSON.stringify(read(sourceOf(shot))) !== JSON.stringify(read(edit.prompt.trim()))) {
        throw Object.assign(new Error('镜头 ' + edit.shot + ' 的改稿需要保留原对白与说话人'),{status:422})
      }
    }
    if (edit.destinationShot != null && !episode.segments.some(s=>s.id!==shot.id && labels.get(s.id)===edit.destinationShot && usable(s.video))) {
      throw Object.assign(new Error('请指定本集中有已采用成片的去向参考镜头'),{status:422})
    }
    const destination = edit.destinationShot && episode.segments.find(s=>labels.get(s.id)===edit.destinationShot)
    const pickup = edit.pickup
    if (pickup && (edit.version || !Number.isInteger(pickup.version) || pickup.version<1
      || !Number.isFinite(pickup.start) || !Number.isFinite(pickup.cut) || pickup.start<0 || pickup.cut-pickup.start<0.25
      || edit.duration-(pickup.cut-pickup.start)<0.5 || !Number.isInteger(pickup.seconds) || pickup.seconds<edit.duration-(pickup.cut-pickup.start)
      || (pickup.tailVersion!=null && (!Number.isInteger(pickup.tailVersion) || pickup.tailVersion<1 || pickup.tailVersion===pickup.version))
      || typeof pickup.prompt!=='string' || !pickup.prompt.trim() || pickup.prompt.length>3000)) throw Object.assign(new Error('尾段补拍的来源、剪点、时长或拍摄要求无效'),{status:422})
    edits.set(shot.id,{revisedPrompt:edit.prompt.trim(),targetSeconds:edit.duration,...(edit.version ? {candidateVersion:edit.version} : {}),
      ...(destination ? {arrivalSource:{shotId:destination.id,videoId:destination.video.id}} : {}),
      ...(pickup ? {pickup:{version:pickup.version,start:pickup.start,cut:pickup.cut,seconds:pickup.seconds,prompt:pickup.prompt.trim(),
        ...(pickup.tailVersion ? {tailVersion:pickup.tailVersion} : {})}} : {})})
  }
  return shots.map(s => ({ id:s.id, number:labels.get(s.id), seconds:s.duration_seconds,
    source:sourceOf(s), initial:s.current_video_id || null,keep:kept.has(s),
    ...(!kept.has(s) && (resume || raw.scope === 'scene' && !raw.rework) && continuation?.changed?.includes(labels.get(s.id)) && !edits.has(s.id) ? {capture:true} : {}),...edits.get(s.id) }))
}

function filmPlan(raw, context, message) {
  const {episode,labels,summary} = context
  const resume = raw.scope === 'episode' && raw.rework !== true && summary?.filmContinuation
  const rows = productionRange(raw,episode,labels,summary?.filmContinuation)
  const active = rows.filter(row => !row.keep)
  const first = active[0]
  const range = first && (first === active.at(-1) ? first.number : first.number + ' 至 ' + active.at(-1).number)
  const scope = !first ? (raw.scope === 'scene' ? '沿用第' + raw.scene + '幕' : '沿用全部镜头') : first !== rows[0] ? '续做 ' + range : range
  return {rows,scope:episode.project.title + ' · ' + scope,instruction:resume ? message : raw.text || message}
}

function filmReply(rows, scope = 'episode') {
  const parts = []
  for (const row of rows) {
    const label = row.keep ? '沿用' : row.capture || !row.initial || row.revisedPrompt && !row.candidateVersion ? '拍摄' : '复核'
    if (parts.at(-1)?.label === label) parts.at(-1).end = row.number
    else parts.push({label,start:row.number})
  }
  return parts.map(p => p.label + ' ' + p.start + (p.end ? ' 至 ' + p.end : '')).join('，') + (scope === 'scene' ? '，仅导出第' + rows[0].number.split('-')[0] + '幕。' : '，合并导出全片。')
}

// Keep small provider overruns inside the planned cut, including the final word.
// H3 can return up to half a second extra even for a four-second shot.
function productionClip(row) {
  if (row.keep && row.appliedSpeed) return {segmentId:row.id,full:true,speed:row.appliedSpeed}
  const take = row.attempts.find(a => a.videoId === row.accepted)
  const seconds = row.targetSeconds || row.seconds
  const overrun = take?.review?.duration - seconds
  const fit = !take?.existing && !row.pickup && seconds > 0 && overrun > 0 && overrun <= Math.min(.5,seconds/8)
  return {segmentId:row.id,full:true,...(fit ? {speed:take.review.duration / seconds} : {})}
}

function createFilmProduction({ store, domain, planTake, submitTake, reviewTake, exportFilm, notify, lockScene, locateArrival, joinPickup }) {
  const running = new Map()
  const stopping = new Map()
  function save(record, fields) {
    Object.assign(record,fields)
    return store.put('job',record,record.episode_id)
  }
  async function produce(record, signal) {
    const spec = record.payload_json.production
    const rows = record.production_shots
    const planned = new Map(rows.map(row => [row.id,row]))
    const episodeId = record.episode_id
    const checkpoint = fields => { signal.throwIfAborted(); return save(record,fields) }
    const update = message => checkpoint({message,progress:Math.round(90 * rows.filter(r => r.accepted).length / rows.length)})
    // Planning and review may be retried without submitting a second video.
    async function readEvidence(operation) {
      try {
        const result = await operation()
        if (result?.verdict !== 'uncertain') return result
      } catch (error) {
        if (signal.aborted || (error.status >= 400 && error.status < 500 && error.status !== 429)) throw error
      }
      await delay(1500,undefined,{signal})
      return operation()
    }
    function current(row) {
      signal.throwIfAborted()
      const shot = store.get(row.id)
      if (!shot || shot.episode_id !== episodeId || (shot.current_video_id || null) !== (row.accepted || row.initial)
        || domain.cleanShotPrompt(sourceOf(shot)) !== (row.appliedPrompt || row.source)
        || shot.duration_seconds !== (row.accepted && row.targetSeconds || row.seconds)
        || (record.production_scene?.shotIds.includes(row.id) && shot.scene_version_id !== record.production_scene.versionId)) {
        throw new Error('镜头 ' + row.number + ' 已被编辑，请按当前分镜重新制作')
      }
      return shot
    }
    function episode() {
      const value = domain.episode(episodeId)
      const numbers = shotNumbers(value.segments)
      const index = value.segments.findIndex(s => s.id === rows[0].id)
      const selected = spec.scope === 'episode' ? value.segments
        : spec.scope === 'scene' ? value.segments.filter(s => numbers.get(s.id).split('-')[0] === String(spec.scene))
        : value.segments.slice(index,index + rows.length)
      if (index < 0 || selected.length !== rows.length || rows.some((r,i) => selected[i]?.id !== r.id || numbers.get(r.id) !== r.number)) {
        throw new Error('分镜顺序发生变化，请重新选择制作范围')
      }
      return value
    }
    checkpoint({status:'RUNNING',error_message:''})
    const working = rows.filter(row => !row.keep)
    if (spec.sceneSource && working.length && !record.production_scene) {
      rows.forEach(current)
      update('正在从已采用的成片选取同场景参考')
      const bound = await readEvidence(()=>lockScene(episode(),working,spec.sceneSource,signal))
      checkpoint({production_scene:bound})
    }
    for (const row of rows) {
      current(row)
      if (row.accepted) continue
      const snapshot = episode()
      snapshot.segments = snapshot.segments.map(segment => {
        const edit = planned.get(segment.id)
        return edit?.revisedPrompt && !edit.accepted ? {...segment,video_prompt:edit.revisedPrompt,duration_seconds:edit.targetSeconds} : segment
      })
      const shotIndex = snapshot.segments.findIndex(s => s.id === row.id)
      const original = snapshot.segments[shotIndex]
      const shot = row.revisedPrompt ? {...domain.segment(original,row.revisedPrompt),video_prompt:row.revisedPrompt,
        description:row.revisedPrompt,duration_seconds:row.targetSeconds,video:null} : original
      if (row.keep) {
        if (!usable(shot.video) || shot.video.id !== row.initial) throw new Error('镜头 ' + row.number + ' 的已选版本不可用')
        row.accepted = shot.video.id
        // A resumed episode keeps the cut and look of the actual selected take.
        const job = shot.video.production_job_id && store.get(shot.video.production_job_id)
        const prior = job?.production_shots?.find(s => s.id === row.id && s.accepted === row.accepted)
        if (prior) {
          row.sceneLook = prior.attempts.find(a => a.videoId === row.accepted)?.plan?.sceneLook
          if (row.seconds === (prior.targetSeconds || prior.seconds)) row.appliedSpeed = productionClip(prior).speed
        }
        update('沿用镜头 ' + row.number + ' 的已选版本')
        continue
      }
      const existingId = row.pickup?.tailVideoId || row.candidateVideoId
      if (!row.attempts.length && (existingId || (!row.capture && !row.revisedPrompt && usable(shot.video)))) {
        const candidate = existingId ? store.get(existingId) : shot.video
        if (!usable(candidate) || candidate.segment_id!==row.id) throw new Error('镜头 '+row.number+' 的候选版本已不可用')
        row.attempts.push({videoId:candidate.id, existing:true,...(row.pickup?.tailVideoId ? {pickupMode:true,key:record.id+'/'+row.id+'/cut'} : {})})
        update('检查镜头 ' + row.number + ' 的已有版本 V'+candidate.version_no)
      }
      const previous = shot.independent_opening ? null : snapshot.segments[shotIndex-1]?.video
      const next = snapshot.segments[shotIndex+1]
      const nextPrompt = next && planned.has(next.id) ? sourceOf(next) : ''
      const nextId = nextPrompt && canCarryFrame(shot,next,planned.get(next.id)) ? next.id : undefined
      const reviewShot = row.revisedPrompt ? {...shot,reviewSource:row.source} : shot
      const inspect = (video,cutNote) => readEvidence(() => reviewTake(reviewShot,video,previous,spec,signal,nextPrompt,cutNote,nextId,
        stage => update('镜头 ' + row.number + ' · ' + stage)))
      while (!row.accepted) {
        current(row)
        const last = row.attempts.at(-1)
        const lastReview = last?.review
        const repair = lastReview?.tailPickup || lastReview?.appearance?.location?.tailPickup
        if (!row.arrivalSource && usable(next?.video) && lastReview?.appearance?.location?.useNextLocation===true) {
          row.arrivalSource = {shotId:next.id,videoId:next.video.id}
          checkpoint({})
        }
        if (!row.pickup && lastReview?.verdict==='retake' && row.attempts.length<=spec.maxRetakes && repair
          && lastReview.appearance?.characters?.every(p=>p.status==='match')
          && Number.isFinite(repair.start) && Number.isFinite(repair.cut) && repair.start>=0 && repair.cut-repair.start>=0.5
          && typeof repair.prompt==='string' && repair.prompt.trim() && repair.prompt.length<=3000) {
          const duration = row.targetSeconds || row.seconds
          const remaining = duration-(repair.cut-repair.start)
          const head = store.get(last.videoId)
          const spoken = readStoredShotDialogue(shot.dialogue).map(d=>d.speaker)
          if (head && remaining>=0.5 && repair.cut<=Number(head.actual_duration_seconds || head.duration_seconds)
            && !spoken.length && !shotPromptDialogue(sourceOf(shot),shot.characters || [],spoken).length) {
            const seconds = (spec.captureDurations || [duration]).find(s=>s>=remaining) || duration
            row.targetSeconds = duration
            row.revisedPrompt ||= row.source
            row.arrival = null
            row.pickup = {automatic:true,version:head.version_no,videoId:head.id,start:repair.start,cut:repair.cut,seconds,prompt:repair.prompt.trim()}
            checkpoint({})
          }
        }
        if (row.pickup && !row.arrivalSource) {
          row.arrivalSource = {shotId:row.id,videoId:row.pickup.videoId,start:row.pickup.start,end:row.pickup.cut}
          checkpoint({})
        }
        if (row.arrivalSource && !row.arrival) {
          update('正在核对镜头 '+row.number+' 的场景参考')
          row.arrival = await readEvidence(()=>locateArrival(snapshot,shot,row.arrivalSource,signal,row.pickup?.prompt))
          current(row)
          checkpoint({})
        }
        if (row.arrival) shot.arrival = row.arrival
        let attempt = row.attempts.find(a=>a.review?.verdict === 'accept') || row.attempts.at(-1)
        if (attempt?.review?.verdict === 'retake' && row.attempts.length > spec.maxRetakes) {
          const candidate = row.attempts.findLast(cutCandidate)
          if (!candidate) throw Object.assign(new Error(filmReviewStop(row)),{retryable:false})
          const video = store.get(candidate.videoId)
          if (!usable(video)) throw new Error('待复核的镜头版本不可用')
          update('正在复核镜头 '+row.number+' 的已有版本 V'+video.version_no+' 能否顺剪')
          const result = await inspect(video,candidate.review.note)
          current(row)
          if (result.verdict==='uncertain') throw new Error('镜头 '+row.number+' 的剪辑待复核')
          candidate.cutReview = result
          if (result.verdict==='accept') {
            candidate.firstReview = candidate.review
            candidate.review = result
            store.put('video',{...store.get(video.id),production_review:result},row.id)
          }
          checkpoint({})
          continue
        }
        if (!attempt || attempt.review?.verdict === 'retake') {
          attempt = { key:record.id + '/' + row.id + '/' + (row.attempts.length+1) }
          row.attempts.push(attempt)
        }
        if (!attempt.videoId) {
          const previous = row.attempts.at(-2)
          if (row.pickup) attempt.pickupMode = true
          const capture = row.pickup ? {...shot,pickup:true,independent_opening:true,scene:null,scene_key:'',scene_order:null,frame_url:null,shot_images:[],video:null,
            video_settings_json:{},video_settings:{},location:row.arrival.description,video_prompt:row.pickup.prompt,description:row.pickup.prompt,duration_seconds:row.pickup.seconds} : shot
          // A rejected input has never reached the provider. Replan it once under
          // the same idempotency key without consuming a filmed retake.
          while (!attempt.videoId) {
            if (!attempt.plan) {
              const revision = attempt.inputRevision
              update((revision ? '正在修正生成前检查问题 ' : previous ? '根据实拍问题重新调优 ' : '正在调优镜头 ') + row.number)
              const brief = revision ? {...spec,instruction:[spec.instruction,'上一稿生成前检查未通过，保留剧情及原对白，修正以下具体问题：'+revision].join('\n')} : spec
              const prior = snapshot.segments[shotIndex-1]
              const accepted = prior && planned.get(prior.id)
              const take = accepted?.attempts.find(a=>a.videoId === accepted.accepted)
              const frame = take?.review?.nextFrame || prior?.video?.production_review?.nextFrame
              const sceneLook = sameScene(prior,capture) && accepted?.accepted === prior.video?.id && !row.arrivalSource
                ? take?.plan?.sceneLook || accepted?.sceneLook : undefined
              const reviewFrame = !canCarryFrame(prior,shot,row) ? {sample:0}
                : frame?.targetId === row.id && frame.videoId === prior.video?.id ? frame : undefined
              attempt.plan = await readEvidence(() => planTake(snapshot,capture,{...brief,sceneLook},previous,signal,reviewFrame))
              current(row)
            }
            update('正在核对镜头 ' + row.number + ' 的素材、调度与对白')
            try {
              const video = await submitTake(snapshot,capture,spec,attempt,record.id,() => current(row),signal)
              attempt.videoId = video.id
              update('正在生成镜头 ' + row.number + ' · 第 ' + row.attempts.length + ' 版')
            } catch (error) {
              if (!error.shotRevision || attempt.inputRevision) throw error
              current(row)
              attempt.inputRevision = error.shotRevision
              delete attempt.plan
              checkpoint({})
            }
          }
        }
        let video = store.get(attempt.videoId)
        while (videoPending.has(video?.status)) {
          await delay(1500,undefined,{signal})
          video = store.get(attempt.videoId)
        }
        current(row)
        if (!usable(video)) throw new Error('镜头 ' + row.number + ' 生成未完成：' + (video?.error_message || video?.status || '版本缺失'))
        const isPickup = row.pickup && (attempt.pickupMode || !row.pickup.automatic)
        if (isPickup && !attempt.pickupVideoId) {
          update('正在剪合镜头 '+row.number+' 的原片与补拍尾段')
          const edited = await joinPickup(snapshot,row,video,attempt.key,()=>current(row))
          current(row)
          attempt.pickupVideoId = video.id
          attempt.videoId = edited.id
          video = edited
          checkpoint({})
        }
        if (!attempt.review) {
          update('正在审看镜头 ' + row.number + ' 的画面与音轨状态')
          const review = await inspect(video)
          current(row)
          attempt.review = review
          store.put('video',{...store.get(video.id),production_review:review},row.id)
          checkpoint({})
        }
        if (attempt.review.verdict === 'retake') continue
        if (attempt.review.verdict !== 'accept') throw new Error('镜头 ' + row.number + ' 暂时无法确认审片结果')
        store.transaction(() => {
          current(row)
          const draft = attempt.plan
          const applied = isPickup ? row.revisedPrompt : draft?.videoPrompt || row.revisedPrompt
          domain.saveSegment(row.id,{ currentVideoId:video.id,status:'READY',...(row.targetSeconds ? {durationSeconds:row.targetSeconds} : {}),
            ...(row.revisedPrompt ? {description:row.revisedPrompt} : {}),
            ...(applied ? {videoPrompt:applied} : {}), ...(!isPickup && draft?.framing ? {framing:draft.framing} : {}) })
          row.accepted = video.id
          row.appliedPrompt = applied || row.source
          update('镜头 ' + row.number + ' 已通过审片')
        })
      }
    }
    const snapshot = episode()
    rows.forEach(current)
    if (spec.scope === 'range' && rows.length === 1) {
      const video = store.get(rows[0].accepted)
      checkpoint({status:'DONE',progress:100,message:'镜头已通过审片',result_json:{output_url:video.output_url,
        duration_seconds:video.actual_duration_seconds || video.duration_seconds,segment_id:rows[0].id,video_id:video.id},
        payload_json:{...record.payload_json,videos:[{video_id:video.id}]}})
      notify(record.id,'DONE')
      return
    }
    const excluded = bypassedFilmShotIds(snapshot.segments)
    const included = rows.filter(row => !excluded.has(row.id))
    if (!included.length) throw new Error('没有参与剪辑的片段')
    checkpoint({message:'正在拼接成片',progress:91})
    const result = await exportFilm(snapshot,included.map(productionClip),patch => {
      if (!signal.aborted) checkpoint({message:patch.message,progress:91+Math.floor((patch.progress || 0)*0.08)})
    })
    const timeline = result.timeline || []
    const timelineSeconds = timeline.reduce((sum,clip) => sum+clip.duration_seconds,0)
    if (!result.output_url || !(result.duration_seconds > 0) || included.length !== timeline.length
      || included.some((row,i) => timeline[i].segment_id !== row.id || !(timeline[i].duration_seconds > 0))
      || Math.abs(result.duration_seconds-timelineSeconds) > 0.12+included.length/30) {
      throw new Error('导出后核对镜序或时长失败，可沿用已通过的镜头重新合成')
    }
    rows.forEach(current)
    episode()
    checkpoint({ status:'DONE',progress:100,message:'成片已导出',result_json:result,
      payload_json:{...record.payload_json,videos:included.map(r => ({video_id:r.accepted})),film_bypass_key:filmBypassKey(snapshot.segments)} })
    notify(record.id,'DONE')
  }
  function launch(record) {
    if (running.has(record.id)) return
    const controller = new AbortController()
    running.set(record.id,controller)
    const task = Promise.resolve().then(() => produce(record,controller.signal)).catch(error => {
      if (controller.signal.aborted) return
      save(record,{ status:'FAILED',error_message:error.message,message:error.message,retryable:error.retryable !== false })
      notify(record.id,'FAILED',error.message)
    }).finally(() => { running.delete(record.id); stopping.delete(record.id) })
    stopping.set(record.id,task)
  }
  function start(action) {
    const id = 'agent-film-'+action.id
    let record = store.get(id)
    if (record?.status === 'DONE' || running.has(id)) return record
    if (store.list('job',action.episodeId).some(j => j.id !== id && active.has(j.status)
      && j.payload_json?.production && j.production_shots.some(r => action.productionShots.some(s => s.id === r.id)))) {
      throw new Error('同一组镜头正在制作')
    }
    if (!record) {
      const singleShot = action.production.scope === 'range' && action.productionShots.length === 1
      record = store.put('job',{id,episode_id:action.episodeId,job_type:singleShot ? 'SHOT_REPAIR' : 'VIDEO_EXPORT',status:'PENDING',progress:0,
        message:'等待制作',payload_json:{production:action.production,film_revision:store.get('workbench-'+action.episodeId)?.data?.film?.revision || null},
        production_shots:action.productionShots.map(s => ({...s,attempts:[]}))},action.episodeId)
    } else {
      // A retry after an evidence or service error resumes the same job and its existing video.
      for (const row of record.production_shots) {
        const last = row.attempts.at(-1)
        if (last?.review?.verdict === 'uncertain') delete last.review
      }
    }
    launch(record)
    return record
  }
  function cancel(id) {
    const record = store.get(id)
    if (!record?.payload_json?.production || !active.has(record.status)) return
    running.get(id)?.abort()
    save(record,{status:'CANCELLED',message:'已停止后续制作'})
  }
  function resume() {
    for (const record of store.list('job')) if (record.payload_json?.production && active.has(record.status)) launch(record)
  }
  async function close() {
    for (const controller of running.values()) controller.abort()
    await Promise.allSettled(stopping.values())
  }
  return { start, resume, cancel, close }
}

module.exports = { createFilmProduction, filmContinuation, filmPlan, filmReply, filmReviewStop, productionRange, productionClip, hasCutCandidate }
