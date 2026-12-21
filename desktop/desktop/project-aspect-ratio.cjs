// @ts-check
const projectAspectRatios = ['16:9', '9:16', '1:1']

// The caller owns the transaction so changes to shots and all canvases commit together.
/** @param {InstanceType<typeof import('./domain.cjs').Domain>} domain @param {string} projectId
 * @param {{ratio:string, previousRatio:string}} change */
function applyProjectRatio(domain, projectId, {ratio, previousRatio}) {
  if (!projectAspectRatios.includes(ratio)) throw Object.assign(new Error('请选择有效的项目画幅'), { status: 422 })
  const project = domain.require(projectId, 'project')
  const currentRatio = project.aspect_ratio || '16:9'
  if (currentRatio !== ratio && currentRatio !== previousRatio) {
    throw Object.assign(new Error('项目画幅已更新，请重新提出修改要求'), { status: 409 })
  }
  if (project.aspect_ratio !== ratio) domain.store.put('project', { ...project, aspect_ratio: ratio })
  for (const episode of domain.store.list('episode', projectId)) {
    const workbench = domain.store.get('workbench-' + episode.id)
    const film = workbench?.data?.film
    if (!film?.ratio || film.ratio === ratio) continue
    domain.store.put('workbench', {
      ...workbench, revision: workbench.revision + 1,
      data: { ...workbench.data, film: { ...film, ratio } },
    }, episode.id)
  }
}

module.exports = { projectAspectRatios, applyProjectRatio }
