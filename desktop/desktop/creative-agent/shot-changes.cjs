// @ts-check
/** @import * as T from '../services/types' */
const { randomUUID } = require('node:crypto')
const { projectAspectRatios, applyProjectRatio } = require('../project-aspect-ratio.cjs')
const { shotLayout } = require('../domain.cjs')
const { normalizeShotImageMention } = require('../shot-image-mention.mjs')
const { normalizeShotNumber } = require('./tools.cjs')

/** @param {T.AgentPlan[]} plans @param {T.Input} scenePlan @param {T.ActionBuilderDeps['failure']} failure */
function orderDraftPlans(plans, scenePlan, failure) {
  const revision = plans.find(plan => plan.tool === 'revise_scene')
  const rewrite = plans.find(plan => plan.tool === 'rewrite_shot_prompts')
  const draft = revision || rewrite
  const cast = plans.find(plan => plan.tool === 'cast')
  let conflict
  if (scenePlan && plans.length && (!revision ||
    ['scene', 'shotCount', 'targetSeconds'].some(key => revision[key] !== scenePlan[key]) ||
    scenePlan.syncScript && !revision.script)) {
    conflict = '分镜草案与已确认的场次、镜数、时长或剧本同步要求不符'
  } else if (rewrite?.script) {
    conflict = '批量改写提示词不能同时改剧本'
  } else if (draft && plans.length > 1 && !(cast && plans.length === 2)) {
    conflict = '一轮只能提交一份分镜改稿，可同时整理一次角色设定'
  }
  if (conflict) throw Object.assign(failure(conflict + '，未修改项目', 422), { sceneConflict:true })
  // Cast analysis binds people to shots and advances their versions. Apply the preview first.
  return draft && cast ? [draft, cast] : plans
}

// Coalesce the standalone ratio tool before enforcing the single-draft rule.
/** @param {T.AgentPlan[]} plans @param {T.ActionBuilderDeps['failure']} failure @param {string} [expectedRatio] */
function mergeRatioPlan(plans, failure, expectedRatio) {
  const ratios = plans.filter(plan => plan.tool === 'set_project_aspect_ratio')
  const draft = plans.find(plan => ['revise_scene', 'rewrite_shot_prompts'].includes(plan.tool))
  if (!draft) {
    if (expectedRatio && plans.length) throw failure('分镜改稿缺失，未修改项目', 422)
    return plans
  }
  const targets = new Set(ratios.map(plan => plan.ratio))
  if (draft.projectRatio != null) targets.add(draft.projectRatio)
  if (expectedRatio) targets.add(expectedRatio)
  if (!targets.size) return plans
  const [projectRatio] = targets
  if (targets.size > 1 || !projectAspectRatios.includes(projectRatio)) {
    throw failure('请指定一个有效的项目画幅', 422)
  }
  return plans.filter(plan => plan.tool !== 'set_project_aspect_ratio')
    .map(plan => plan === draft ? {...draft, projectRatio} : plan)
}

/** @param {T.AgentPlan} revision @param {T.AgentPlan} initial */
function sameDraftScope(revision, initial) {
  if (!revision || revision.projectRatio !== initial.projectRatio) return false
  if (initial.tool === 'revise_scene') {
    return revision.scene === initial.scene && revision.shotCount === initial.shotCount
      && revision.targetSeconds === initial.targetSeconds && Boolean(revision.script) === Boolean(initial.script)
  }
  return initial.tool !== 'rewrite_shot_prompts' ||
    (normalizeShotNumber(revision.firstShot) === normalizeShotNumber(initial.firstShot)
      && normalizeShotNumber(revision.lastShot) === normalizeShotNumber(initial.lastShot))
}

// Correct one invalid field. The normal preview validator still runs over every row.
/** @param {T.AgentPlan} plan @param {{field?:string,shot?:string}} error */
function fieldRepair(plan, {field,shot}) {
  if (field === 'script' && plan.tool === 'revise_scene' && plan.script) {
    return {
      instruction:'只返回 {"script":{"start":"原本场首行","until":下一场首行或null,"heading":"新场标题"}}，保留新标题。原边界 '+JSON.stringify(plan.script),
      apply:/** @param {T.AgentPlan} answer */ answer => answer?.script && typeof answer.script === 'object'
        ? {...plan,script:answer.script} : null,
    }
  }
  if (!shot || !['duration','text'].includes(field) || !Array.isArray(plan.shots)) return
  const rows = /** @type {T.AgentPlan[]} */ (plan.shots)
  const targets = rows.filter(row => normalizeShotNumber(row?.shot) === shot)
  if (targets.length !== 1) return
  const row = targets[0]
  const value = field === 'duration' ? '整镜整数秒' : '本镜完整提示词（1至4000字）'
  const outline = rows.map(item => [item?.shot,item?.duration,item?.scriptText?.slice?.(0,120)])
  return {
    instruction:'仅修复该字段，返回 '+JSON.stringify({shot,[field]:value})+'。镜号、时长、剧情 '+JSON.stringify(outline)
      + '。原镜稿 '+String(row.text || '').slice(0,4000),
    /** @param {T.AgentPlan} answer */
    apply(answer) {
      if (normalizeShotNumber(answer?.shot) !== shot || answer[field] == null) return null
      const changed = {...row,[field]:answer[field]}
      if (field === 'text') delete changed.useCurrent
      return {...plan,shots:rows.map(item => item === row ? changed : item)}
    },
  }
}

/** @param {string} ratio @param {T.Episode} episode @param {T.ActionBuilderDeps['failure']} failure */
function planRatio(ratio, episode, failure) {
  if (!episode) throw failure('请先打开要修改的项目', 422)
  if (!projectAspectRatios.includes(ratio)) throw failure('请选择项目画幅 ' + projectAspectRatios.join('、'), 422)
  const previousRatio = episode.project.aspect_ratio || '16:9'
  return { ratioChange:{ratio, previousRatio}, caption:previousRatio === ratio ? ratio : previousRatio + ' → ' + ratio }
}

/** @param {T.Action} action @param {T.AgentPlan} raw @param {T.Episode} episode @param {T.ActionBuilderDeps['failure']} failure */
function withRatio(action, raw, episode, failure) {
  if (raw.projectRatio == null) return action
  const { ratioChange } = planRatio(raw.projectRatio, episode, failure)
  return { ...action, ratioChange }
}

/**
 * @param {T.AgentPlan} raw
 * @param {T.ProjectContext} context
 * @param {string} label
 * @param {Pick<T.ActionBuilderDeps,'domain'|'failure'|'validateStoryboardPrompt'|'promptDuration'|'storyboardDraftError'>} deps
 */
function planShotChanges(raw, context, label, { domain, failure, validateStoryboardPrompt, promptDuration, storyboardDraftError }) {
  const { episode } = context
  if (raw.tool === 'remove_shots') {
    if (!episode?.segments.length || !Array.isArray(raw.remove) || !raw.remove.length) throw failure('请指定要移除的镜头号', 422)
    if (raw.updates != null && !Array.isArray(raw.updates)) throw failure('请逐镜列出同时修改的内容', 422)
    const seen = new Set()
    /** @param {unknown} value */
    function resolve(value) {
      const number = normalizeShotNumber(value)
      const shot = context.byNumber.get(number)
      if (!shot || !number) throw failure('找不到指定的镜头，请核对镜头号', 422)
      if (seen.has(shot.id)) throw failure('镜头 ' + number + ' 只能编辑或移除一次', 422)
      seen.add(shot.id)
      return { number, shot }
    }
    const removed = raw.remove.map(value => {
      const {number,shot} = resolve(value)
      return { id:shot.id, number }
    })
    const drafts = (raw.updates || []).map(/** @param {T.Input} item */ item => {
      const {number,shot} = resolve(item?.shot)
      const seconds = promptDuration(item.duration,shot,number)
      const prompt = item.text == null ? shot.video_prompt || ''
        : validateStoryboardPrompt(domain.cleanShotPrompt(item.text), '镜头 ' + number)
      const text = normalizeShotImageMention(prompt, number)
      return { id:shot.id, number, text, seconds, durationBefore:shot.duration_seconds, initial:shot.current_video_id }
    })
    return {
      id:randomUUID(), tool:raw.tool, label, status:'PROPOSED', episodeId:episode.id,
      scope:episode.project.title + ' · 移除 ' + removed.map(row => row.number).join('、'),
      removed, drafts, scriptBefore:episode.script || '', layoutBefore:shotLayout(episode.segments),
    }
  }
  if (!episode?.segments.length) return null
  const existing = episode.segments
  const first = existing.findIndex(item => context.labels.get(item.id) === normalizeShotNumber(raw.firstShot))
  const last = raw.lastShot === 'end' ? existing.length - 1
    : existing.findIndex(item => context.labels.get(item.id) === normalizeShotNumber(raw.lastShot))
  if (first < 0 || last < first) throw failure('请给出要改写提示词的起止镜号', 422)
  const targets = existing.slice(first, last + 1)
  const byNumber = new Map((Array.isArray(raw.shots) ? raw.shots : [])
    .map(item => [normalizeShotNumber(item?.shot), item]))
  const drafts = targets.map(item => {
    const number = context.labels.get(item.id)
    const row = byNumber.get(number)
    let prompt, seconds
    try {
      prompt = validateStoryboardPrompt(domain.cleanShotPrompt(row?.text), `镜头 ${number}`)
      seconds = promptDuration(row.duration, item, number)
    } catch (error) {
      if (row && error.storyboardDraft) Object.assign(error,{field:prompt ? 'duration' : 'text', shot:number})
      throw error
    }
    return { id: item.id, number, seconds, durationBefore: item.duration_seconds, text: normalizeShotImageMention(prompt, number) }
  })
  if (raw.shots.length !== targets.length || byNumber.size !== targets.length) {
    throw storyboardDraftError('批量改写草案含重复或范围外的镜头')
  }
  return withRatio({
    id: randomUUID(), tool: raw.tool, label, status: 'PROPOSED', episodeId: episode.id,
    scope: `${episode.project.title} · ${drafts[0].number} 至 ${drafts.at(-1).number}`,
    drafts, scriptBefore: episode.script || '', layoutBefore: shotLayout(existing),
  }, raw, episode, failure)
}

/** @param {T.Action} action @param {Pick<T.ExecutorDeps,'domain'|'store'|'failure'>} deps */
function applyShotChanges(action,{domain,store,failure}) {
  return store.transaction(() => {
    const {episodeId,drafts} = action
    const current = domain.episode(episodeId)
    const removed = new Set((action.removed || []).map(/** @param {{id:string}} r */ r => r.id))
    const changed = drafts.filter(draft => {
      const shot = store.get(draft.id)
      return shot?.video_prompt !== draft.text || draft.durationBefore != null && shot?.duration_seconds !== draft.seconds
    })
    if ((current.script || '') !== action.scriptBefore
      || ((removed.size || changed.length) && shotLayout(current.segments) !== action.layoutBefore)) {
      throw failure('预览后剧本或分镜有改动，请重新预览',409)
    }
    if (removed.size || changed.length) domain.snapshotShots(current,removed.size ? '移除分镜前' : '改写提示词前')
    for (const draft of changed) {
      if (removed.size) {
        domain.saveSegment(draft.id, { videoPrompt: draft.text, durationSeconds: draft.seconds })
      } else {
        const shot = domain.require(draft.id, 'segment')
        store.put('segment', { ...shot, video_prompt: draft.text,
          ...(draft.durationBefore != null ? { duration_seconds: draft.seconds } : {}) }, episodeId)
      }
    }
    const kept = current.segments.filter(s => !removed.has(s.id))
    if (removed.size) {
      for (const s of current.segments) if (removed.has(s.id)) store.delete(s.id)
      kept.forEach((s,i) => {
        if (s.segment_index !== i+1) domain.saveSegment(s.id,{segmentIndex:i+1})
      })
    }
    if (action.ratioChange) applyProjectRatio(domain, current.project_id, action.ratioChange)
    const first = current.segments.findIndex(s => removed.has(s.id))
    const segmentId = drafts[0]?.id || kept[Math.max(0,first-1)]?.id
    return { result:{episodeId,segmentId,step:'shots'} }
  })
}

/** @param {T.Action} action */
function removalReply(action) {
  const remove = action.removed.map(/** @param {{number:string}} s */ s => s.number).join('、')
  const updates = action.drafts.map(d => d.seconds === d.durationBefore
    ? '更新 ' + d.number + ' 的提示词' : d.number + ' 从 ' + d.durationBefore + ' 秒调到 ' + d.seconds + ' 秒')
  return ['移除 ' + remove,...updates].join('，') + '。'
}

module.exports = {fieldRepair, mergeRatioPlan, orderDraftPlans, sameDraftScope, planRatio, withRatio, planShotChanges,applyShotChanges,removalReply}
