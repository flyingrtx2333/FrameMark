// @ts-check
export const workspaceSteps = ['script','assets','shots','stage3d','film']
/** @param {boolean} episode @param {boolean} shots @param {string} [step] */
export function agentWorkspace(episode,shots,step) {
  if (!episode) return 'home'
  if (!shots) return 'episode'
  return workspaceSteps.includes(step) ? step : 'shots'
}
/** @param {boolean} selected */
export const scriptExcerptLength = selected => selected ? 1200 : 3200
