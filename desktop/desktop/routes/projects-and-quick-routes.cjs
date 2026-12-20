// @ts-check
/** @import * as T from '../services/types' */
const { episodePicker, setCompletion, projectCard } = require('../episode-navigation.cjs')
const { snake, requireText } = require('../domain.cjs')
const { cloudProviderForModel } = require('../cloud-h3.cjs')
const { vgenvTierForModel } = require('../vgenv-model.mjs')
const { projectTitleGuidance, parseProjectTitle } = require('../creative-script.cjs')

/** @param {T.ProjectsAndQuickRoutesDeps} deps */
function createProjectsAndQuickRoutes({
  UNHANDLED,
  store,
  domain,
  settings,
  ai,
  createComicProject,
  cancelVgenvVideo,
  updateEntity,
  selectedCastImage,
  saveCastImage,
  projectVisualStyle,
  generateVideo,
  videoPending,
  failure,
}) {
  /** @param {string} method @param {URL} url @param {string} p @param {string[]} parts @param {T.Input} data */
  async function handleProjectsRoute(method, url, p, parts, data) {
    if (p === '/api/story/comic-projects' && method === 'POST') return createComicProject(data)
    if (p === '/api/story/projects') {
      if (method === 'POST') {
        const { importedScript, ...project } = data
        if (importedScript === undefined) return domain.createProject(project)
        const script = requireText(importedScript, '剧本')
        let { title } = project
        if (settings().textModel && settings().baseUrl) {
          try {
            const prompt = ['为导入的短剧剧本确定片名，只输出 JSON 对象，包含 title。', projectTitleGuidance, JSON.stringify({ script })].join('\n')
            title = parseProjectTitle(JSON.parse(await ai.text(prompt, true, { stage: '导入剧本起标题' }))?.title)
          } catch {
            // An imported script can still be opened using the filename as its project title.
          }
        }
        return domain.createProject({ ...project, title }, (created) => {
          domain.saveScript(created.id, { content: script })
          return domain.episode(created.id)
        })
      }
      const view = url.searchParams.get('navigation_only') === 'true' ? 'navigation' : url.searchParams.get('view')
      return domain.projects(url.searchParams.get('keyword'), view)
    }
    if (parts[2] === 'projects') {
      const id = parts[3]
      const project = domain.require(id, 'project')
      const suffix = parts[4]
      if (suffix === 'segments' && parts[6] === 'videos' && parts[8] === 'cancel' && parts.length === 9 && method === 'POST') {
        const segment = domain.require(parts[5], 'segment')
        const video = domain.require(parts[7], 'video')
        if (segment.project_id !== id || video.segment_id !== segment.id) throw failure('找不到此镜头的视频任务', 404)
        return cancelVgenvVideo(video)
      }
      if (!suffix) {
        if (method === 'GET') return domain.project(id)
        if (method === 'PATCH') {
          if (Object.prototype.hasOwnProperty.call(data, 'title')) {
            const title = String(data.title || '').trim()
            if (!title) throw failure('项目名称不能为空', 422)
            data = { ...data, title: title.slice(0, 120) }
          }
          return updateEntity('project', id, data)
        }
        if (method === 'DELETE') {
          store.transaction(() => {
            const episodes = store.list('episode', id).map((item) => item.id)
            const segments = episodes.flatMap((episodeId) => store.list('segment', episodeId).map((item) => item.id))
            const parents = [id, ...episodes, ...segments]
            store.db.prepare(`DELETE FROM documents WHERE parent IN (${parents.map(() => '?').join(',')}) OR json_extract(body,'$.project_id') = ?`).run(...parents, id)
            store.delete(id)
          })
          return { deleted: true }
        }
      }
      if (suffix === 'episodes' && parts.length === 5) {
        if (method === 'POST') return domain.createEpisode(id, data.title)
        if (method === 'GET') return episodePicker(store, project)
      }
      if (suffix === 'episodes' && parts.length === 7 && method === 'PUT') {
        const episodeId = parts[5]
        if (domain.require(episodeId, 'episode').project_id !== id) throw failure('剧集不属于当前项目', 422)
        if (parts[6] === 'resume') {
          if (!['script','assets','shots','stage3d','film'].includes(data.step)) throw failure('工作台页面无效', 422)
          const key = 'resume-' + id
          const previous = store.get(key, 'project-resume')
          if (previous?.episode_id !== episodeId || previous.step !== data.step) {
            store.put('project-resume', { id:key, episode_id:episodeId, step:data.step }, id)
          }
          return { saved:true }
        }
        if (parts[6] === 'completion') {
          if (typeof data.completed !== 'boolean') throw failure('完成状态无效', 422)
          store.transaction(() => setCompletion(store, project, episodeId, data.completed))
          return projectCard(store, domain.require(id, 'project'))
        }
      }
      if (suffix === 'style' && method === 'PUT') {
        if (data.styleVersionId) domain.require(data.styleVersionId, 'style-version')
        return store.put('project', { ...project, active_style_version_id: data.styleVersionId || null })
      }
      if (suffix === 'cast') {
        const castId = parts[5]
        if (!castId) {
          if (method === 'GET') return domain.projectCast(id)
          const name = data.name || data.extractedName || data.castName || '新角色'
          const existing = store.list('cast', id).find((item) => item.extracted_name === name)
          const media = selectedCastImage(data)
          return store.transaction(() => {
            const cast = store.put('cast', { ...existing, ...snake(data), project_id: id, extracted_name: name, role_type: data.roleType || existing?.role_type || 'MAJOR' }, id)
            return media ? saveCastImage(cast, media, projectVisualStyle(id)).cast : cast
          })
        }
        const cast = domain.require(castId, 'cast')
        if (cast.project_id !== id) throw failure('角色不属于此项目', 422)
        if (method === 'DELETE') {
          store.delete(castId)
          return { deleted: true }
        }
        if (parts[6] === 'name') return store.put('cast', { ...cast, extracted_name: requireText(data.name, '角色名称', 120), description: data.description || cast.description }, id)
        const media = selectedCastImage(data)
        if (media) return store.transaction(() => saveCastImage({ ...cast, ...snake(data) }, media, projectVisualStyle(id)).cast)
        return store.put('cast', { ...cast, ...snake(data) }, id)
      }
    }
    return UNHANDLED
  }

  /** @param {string} method @param {URL} url @param {string} p @param {string[]} parts @param {T.Input} data */
  async function handleQuickAndMiscRoute(method, url, p, parts, data) {
    if (parts[2] === 'jobs' && method === 'GET') return domain.require(parts[3], 'job')
    if (parts[2] === 'videos' && method === 'GET') return domain.require(parts[3], 'video')
    if (p === '/api/story/quick-videos/conversation') return { items: store.list('video', 'quick').reverse(), has_more: false, next_cursor: null }
    if (p === '/api/story/generation-history/overview') {
      const { buildVideoHistoryOverview } = require('../history-overview.cjs')
      const range = url.searchParams.get('range') || 'all'
      const keyword = (url.searchParams.get('keyword') || '').trim().toLowerCase()
      return buildVideoHistoryOverview(store, { range, keyword })
    }
    if (p === '/api/story/ai-usage/overview') {
      const { buildAiUsageOverview } = require('../ai-usage.cjs')
      return buildAiUsageOverview(store, { range: url.searchParams.get('range') || 'all' })
    }
    if (p === '/api/story/quick-videos/history' || p === '/api/story/generation-history') {
      const state = url.searchParams.get('state') || 'ALL'
      const range = url.searchParams.get('range') || 'all'
      const keyword = (url.searchParams.get('keyword') || '').trim().toLowerCase()
      const offset = Math.max(0, parseInt(url.searchParams.get('offset'), 10) || 0)
      const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit'), 10) || 20))
      const { items, total } = store.videoHistory(state, offset, limit, keyword, range)
      /** @param {T.Video} video */
      function generationProviderInfo(video) {
        let original = video
        const seen = new Set([video.id])
        while (original.edit?.source_video_id || original.upscale?.source_video_id) {
          const source = store.get(original.edit?.source_video_id || original.upscale?.source_video_id, 'video')
          if (!source || seen.has(source.id)) break
          seen.add(source.id)
          original = source
        }
        const provider = original.cloud_h3_provider || cloudProviderForModel(original.model_name)?.model.provider_key
          || (String(original.model_name || '').startsWith('优云 ') ? 'compshare' : undefined)
        return {
          generation_provider: provider,
          generation_tier: provider === 'vgenv' ? original.request_json?.tier || vgenvTierForModel(original.model_name) : undefined,
        }
      }
      return { items: items.map((video) => ({ ...video, ...generationProviderInfo(video) })), total }
    }
    if (p === '/api/story/quick-videos') {
      if (method === 'POST') return generateVideo(null, data, true)
      return store.list('video', 'quick')
    }
    if (parts[2] === 'quick-videos' && parts[3] && parts.length === 4) {
      const video = domain.require(parts[3], 'video')
      if (method === 'DELETE') {
        if (video.cloud_h3_provider && videoPending(video)) throw failure('云端任务仍在处理', 409)
        store.delete(video.id)
        return { deleted: true }
      }
      return video
    }
    if (p === '/api/story/workbench/voices') return { items: [] }
    if (p === '/api/story/admin/video-templates' && method === 'POST') {
      const cover = domain.require(data.coverAssetId, 'media')
      const slots = /** @type {T.TemplateSlot[]} */ (data.slots || []).map((slot, index) => {
        const asset = domain.require(slot.assetId, 'media')
        return { key: 'slot-' + index, asset_id: asset.id, label: slot.label, replaceable: Boolean(slot.replaceable), reference: { url: asset.url, media_type: asset.mime_type.startsWith('video/') ? 'video' : 'image' } }
      })
      return store.put('template', { name: requireText(data.name, '模板名称', 120), description: data.description || '', status: 'DRAFT', version: 1, cover_url: cover.url, example_url: data.exampleAssetId ? store.get(data.exampleAssetId)?.url : null, config: data.config, spec: data.config, editor_slots: slots, slots })
    }
    if (parts[2] === 'admin' && parts[3] === 'video-templates' && parts[4]) {
      const current = domain.require(parts[4], 'template')
      if (data.version !== current.version) throw failure('模板版本已更新，请重新打开', 409)
      if (parts[5] === 'status') return store.put('template', { ...current, status: data.status === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT', version: current.version + 1 })
      const cover = data.coverAssetId === 'existing' ? current.cover_url : domain.require(data.coverAssetId, 'media').url
      const slots = /** @type {T.TemplateSlot[]} */ (data.slots || []).map((slot, index) => {
        const asset = domain.require(slot.assetId, 'media')
        return { key: 'slot-' + index, asset_id: asset.id, label: slot.label, replaceable: Boolean(slot.replaceable), reference: { url: asset.url, media_type: asset.mime_type.startsWith('video/') ? 'video' : 'image' } }
      })
      return store.put('template', { ...current, name: requireText(data.name, '模板名称', 120), description: data.description || '', cover_url: cover, config: data.config, spec: data.config, editor_slots: slots, slots, version: current.version + 1 })
    }
    if (p === '/api/story/video-templates' || p === '/api/story/admin/video-templates') return store.list('template').filter((item) => p.includes('/admin/') || item.status === 'PUBLISHED')
    if (parts[2] === 'video-templates' && parts[3]) {
      const template = domain.require(parts[3], 'template')
      if (!parts[4]) return template
      if (data.version !== template.version) throw failure('模板已更新，请重新打开', 409)
      if (parts[4] === 'estimate') return { sufficient: Boolean(settings().videoModel), billing_mode: 'BYOK', estimated_cost_cny: null, reserve_amount: null }
      if (parts[4] === 'generate') {
        if (data.confirmCost !== true) throw failure('请确认使用接口生成', 422)
        const previous = store.list('video', 'quick').find((item) => data.idempotencyKey && item.request_json?.idempotencyKey === data.idempotencyKey)
        if (previous) return previous
        const ids = template.slots.map(/** @param {{replaceable: boolean, asset_id: string, key: string}} slot */ (slot) => (slot.replaceable && data.replacements?.[slot.key]) || slot.asset_id)
        return generateVideo(null, { ...template.config, referenceAssetIds: ids, idempotencyKey: data.idempotencyKey }, true)
      }
    }
    return UNHANDLED
  }

  return { handleProjectsRoute, handleQuickAndMiscRoute }
}

module.exports = { createProjectsAndQuickRoutes }
