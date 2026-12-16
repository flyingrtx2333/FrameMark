export const episodeStatus = { EMPTY: '未开始', WORKING: '制作中', COMPLETED: '已完成' }

export function episodeTitle(episode) {
  return String(episode?.title || '').replace(/^第\s*\d+\s*集\s*[·．.：:—-]?\s*/, '').trim()
}
