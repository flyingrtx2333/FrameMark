// @ts-check
/** @import * as T from '../services/types' */
const { randomUUID } = require('node:crypto')
const { limit } = require('./tools.cjs')

/**
 * @param {T.AgentPlan} raw
 * @param {T.ProjectContext} context
 * @param {number[]} durations
 * @param {Pick<T.ActionBuilderDeps, 'domain' | 'resolveShot' | 'failure'>} deps
 */
function planInsertion(raw, context, durations, { domain, resolveShot, failure }) {
  const { episode } = context
  if (!episode?.segments.length) throw failure('请先打开已有分镜的剧集', 422)
  const before = raw.beforeShot != null && raw.beforeShot !== ''
  const after = raw.afterShot != null && raw.afterShot !== ''
  if (before === after) throw failure('要在哪一镜前或后插入？', 422)
  const anchor = resolveShot(before ? raw.beforeShot : raw.afterShot, context)
  if (!anchor) throw failure('找不到指定的镜头，请核对镜头号', 422)
  if (!Array.isArray(raw.shots) || !raw.shots.length) throw failure('新增分镜要拍什么？', 422)
  if (episode.segments.length + raw.shots.length > 200) throw failure('每集最多 200 个分镜', 422)

  const drafts = raw.shots.map(item => ({
    text: domain.cleanShotPrompt(limit(item?.text, 4000)),
    duration: Number(item?.duration ?? Math.min(...durations)),
    speakers: Array.isArray(item?.speakers) ? item.speakers.map(/** @param {unknown} name */ name => limit(name, 100)).filter(Boolean) : [],
  }))
  if (drafts.some(item => !item.text)) throw failure('新增分镜缺少画面内容', 422)
  if (drafts.some(item => !durations.includes(item.duration))) {
    throw failure(`当前模型支持的分镜时长为 ${durations.join('、')} 秒`, 422)
  }
  return {
    id: randomUUID(), tool: 'insert_shots', label: `插入 ${drafts.length} 个分镜`,
    scope: `${episode.project.title} · 镜头 ${context.labels.get(anchor.id)} ${before ? '前' : '后'}`,
    verbatim: raw.verbatim === true, status: 'PROPOSED', episodeId: episode.id, drafts,
    ...(before ? { beforeSegmentId: anchor.id } : { afterSegmentId: anchor.id }),
    layoutBefore: episode.segments.map(item => item.id),
  }
}

module.exports = { planInsertion }
