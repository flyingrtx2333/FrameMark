const path = require('node:path')
const { shotReviewFrames } = require('./film.cjs')
const { castDirectionImages, readStoryboardJson } = require('./storyboard.cjs')

async function reviewShotContinuity({ video, previous, cast, directory, ffmpeg, writeDirection }) {
  const unknown = { status:'uncertain', note:'画面取样不足，需连看两镜确认。' }
  if (!ffmpeg || !previous?.output_url || !video.output_url) return unknown
  const samples = await Promise.all([previous, video].map(take => shotReviewFrames({
    filename:path.join(directory,'media',path.basename(take.output_url)), ffmpeg, cut:take === previous ? video.continuity_source.selectedCut : undefined,
  })))
  if (samples.some(sample => !sample)) return unknown
  const labels = ['前镜采用版本：由左上至右下依次是起幅、中段、后段、收尾。','新成片：由左上至右下依次是起幅、中段、后段、收尾。']
  const images = samples.map((dataUrl,i) => ({ dataUrl,label:labels[i] }))
  const prompt = [
    '你是场记。连看前镜与新成片的取样，再用本镜角色定装核对身份。只评价从这些画面能验证的接戏。',
    '核对人物脸、头发、服装，光线和天气，剪接两侧的动作与空间。按本镜剧本识别有意换场或换人；换场时核对新地点是否建立，前镜的人物和道具有没有被错误复制。严格续接才要求原姿态、机位吻合。',
    '用中文返回 JSON {"status":"consistent|mismatch|uncertain","note":"用一到两句指出剪接两侧的具体画面，有问题优先写明位置"}。证据不足用 uncertain。不得依据提示词推断画面已经做到，静帧不能验证声音。',
    JSON.stringify({ transition:video.continuity_source.mode, shot:video.source_prompt }),
  ].join('\n')
  let sawBoth = false
  const result = readStoryboardJson(await writeDirection(prompt,[...images,...castDirectionImages(cast)], {
    onImageInput:seen => { sawBoth = labels.every(label => seen.includes(label)) }, signal:AbortSignal.timeout(120000),
  }))
  if (!sawBoth || !['consistent','mismatch','uncertain'].includes(result?.status) || typeof result.note !== 'string' || !result.note.trim()) return unknown
  return { status:result.status, note:result.note.trim().slice(0,240) }
}

module.exports = { reviewShotContinuity }
