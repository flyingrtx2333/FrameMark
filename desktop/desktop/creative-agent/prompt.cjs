// @ts-check
const { workspaceForPrompt, directoryForPrompt } = require('./context-budget.cjs')
const { guideFor } = require('./tool-guide.cjs')
const { agentWorkspace } = require('../../shared/contracts/agent-context.mjs')

/**
 * Splits the creative-agent prompt into:
 * 1. `staticPrefix`: immutable rules, capability guidance, and tool catalog
 *    (zero per-turn dynamic values -> maximizes LLM KV Prompt Cache hits).
 * 2. `dynamicSuffix`: models, durations, actionLimit, research preview,
 *    current workspace, memory summary, history, and user message.
 * @param {import('../services/types').PromptInput} input
 */
function buildTurnPromptParts({
  context,
  options,
  durations,
  actionLimit,
  autoConfirm,
  memory,
  history,
  attachments,
  rawAttachmentIds,
  visualImages,
  text,
}) {
  const hasEpisode = Boolean(context.episode)
  const hasSegments = Boolean(context.episode?.segments.length)
  const hasResearch = Boolean(context.research)
  const hasSelectedCharacters = Boolean(context.selectedCharacters?.length)

  const scope = agentWorkspace(hasEpisode,hasSegments,context.step)
  const guide = guideFor(scope,hasResearch)
  const staticPrefix = guide.prefix
  const disclosed = new Set(guide.loaded)
  /** @param {unknown[]} names */
  function toolDetails(names) {
    const keys = new Set(names.filter(/** @returns {key is string} */ key=>typeof key==='string' && guide.known.has(key)))
    const result = guide.explain(keys,disclosed)
    keys.forEach(key=>disclosed.add(key))
    return result
  }

  const dynamicSuffix = [
    autoConfirm ? '本轮已选择全部确认。回复简述即将提交的操作及目标，不要求用户再确认。' : '需要确认的工具操作提示用户预览并确认，直接执行的工具无需确认。',
    hasSelectedCharacters && 'selectedCharacters 是用户在设定库中明确选中的本轮出图目标。每个目标提交一个 character 操作，原样填写 castId 和 lookId，沿用角色及造型档案，不新增角色、不遗漏或重复。先结合剧本、角色描述、项目画风及已有参考图完善各自的出图要求。查看当前绑定人物参考图，以图中的性别、年龄、面容、发型及标志特征维持人物身份；旧描述与图冲突时，不沿用冲突的人物外貌，只按所选造型调整服饰和道具。明确要求改变人物身份时才修改相应特征。编号只用于工具参数，不写进图片提示词。',
    `本轮操作数量上限：actions 最多 ${actionLimit} 个。`,
    hasSegments && '当前可用视频模型：' + JSON.stringify(options?.models.map((m) => ({
      modelName: m.model_name, name: m.display_name, resolutions: m.resolutions,
    }))),
    hasSegments && `新增镜头可选秒数：${durations.join('、')}。`,
    hasResearch && '项目场景与最近项目对话（完整资料可通过 lookup 调取）：' + JSON.stringify(directoryForPrompt(context.research, history.length)),
    `当前工作区：${JSON.stringify(workspaceForPrompt(context))}`,
    context.episode?.project?.ai_writer_instruction && '本项目的创作要求（仅用于写作，本轮明确修改的事项优先）：' + context.episode.project.ai_writer_instruction,
    memory?.text && `较早对话的摘要（续聊资料。当前工作区、最近对话及本轮要求优先）：${JSON.stringify(memory.text)}`,
    `最近对话：${JSON.stringify(history)}`,
    attachments.length < new Set(rawAttachmentIds).size && '部分本轮附图已移除。请先查项目和历史图片，必须使用该原图且找不到时再向用户询问。',
    visualImages.length && '以下图像内容带有图片编号与来源。按编号与最近对话中的 imageId、baseImageId、editReferenceImageId、resultImageId 对照。',
    `用户消息：${text}`,
  ].filter(Boolean).join('\n')

  return { staticPrefix, dynamicSuffix, toolDetails, scope, prompt: `${staticPrefix}\n${dynamicSuffix}` }
}

module.exports = { buildTurnPromptParts }
