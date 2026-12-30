// @ts-check
/** @import * as T from '../services/types' */
const fsp = require('node:fs/promises')
const path = require('node:path')
const archives = require('../workspace-archive.cjs')
const { libraryId, readProductionRules, normalizeProductionRules } = require('../production-rules.cjs')
const { localConfig, validateConfig, isLocal, modelName: h3ModelName } = require('../local-h3.cjs')
const { providerFor, cloudProviderForModel } = require('../cloud-h3.cjs')
const { vgenvTiers } = require('../vgenv-model.mjs')
const { normalizeBaseUrl: normalizeMinimaxBaseUrl, DEFAULT_MINIMAX_BASE_URL } = require('../minimax-context-ir.cjs')
const { backfillScenes } = require('../agent-scene-archive.cjs')
const { defaultUpscaleHost, defaultUpscaleModel, upscaleModels, validUpscaleHost } = require('../video-upscale.cjs')
const comfyImage = require('../comfy-image.cjs')
const voice = require('../voice/remote.cjs')
const presets = require('../style-presets.json')
const { slot, activeKeys, indexKeys, keyState } = require('../provider-keys.cjs')
const { deleteProjectDocuments } = require('../project-cleanup.cjs')

/** @param {T.SettingsRoutesDeps} deps */
function createSettingsRoutes({
  UNHANDLED,
  store,
  domain,
  directory,
  vault,
  settings,
  getProfile,
  textConnection,
  validateTextReasoningEffort,
  providerKeys,
  localVideoConfig,
  preferredVgenvTier,
  videoModels,
  comicOptions,
  h3,
  cloudH3,
  cloudKey,
  ai,
  storage,
  scheduler,
  frameLibrary,
  checkUpdate,
  performanceSnapshot,
  failure,
}) {
  return /** @param {string} method @param {string} p @param {T.Input} data */ async function handleSettingsRoute(method, p, data, { importMedia = undefined } = {}) {
    if (p === '/api/auth/me' || (p === '/api/story/profile' && method === 'GET')) return getProfile()
    if (p === '/api/story/profile' && method === 'PATCH') {
      store.put('profile', { id: 'local-profile', ...store.get('local-profile'), ...data })
      return getProfile()
    }
    if (p === '/api/local/production-rules') {
      const current = readProductionRules(store)
      if (method === 'GET') return current
      if (method === 'PUT') {
        if (data.revision !== current.revision) throw failure('规则库已更新，请重新打开后编辑', 409)
        const rules = normalizeProductionRules(data.rules)
        return store.put('production-rules', { id: libraryId, revision: current.revision + 1, rules })
      }
    }
    if (p === '/api/local/settings') {
      if (method === 'GET') {
        const keys = activeKeys(await vault.load(), settings())
        return {
          ...localConfig(settings()),
          ...await voice.options(settings()),
          vgenvTier: preferredVgenvTier(),
          vgenvTiers,
          upscaleHost: settings().upscaleHost || defaultUpscaleHost,
          upscaleModel: settings().upscaleModel || defaultUpscaleModel,
          upscaleModels,
          rifeDevice: settings().rifeDevice || 'local',
          rifeHost: settings().rifeHost || settings().upscaleHost || defaultUpscaleHost,
          imageBackend: settings().imageBackend || 'openai',
          imageBaseUrl: settings().imageBaseUrl || '',
          imageHost: settings().imageHost || comfyImage.DEFAULT_IMAGE_HOST,
          imagePort: Number(settings().imagePort || comfyImage.DEFAULT_IMAGE_PORT),
          comfyImageModel: settings().comfyImageModel || comfyImage.DEFAULT_COMFY_MODEL,
          minimaxBaseUrl: settings().minimaxBaseUrl || DEFAULT_MINIMAX_BASE_URL,
          useMinimaxIr: typeof settings().useMinimaxIr === 'boolean' ? settings().useMinimaxIr : Boolean(keys.minimaxApiKey),
          ...keyState(keys),
        }
      }
      if (method === 'PUT') {
        const allowed = ['baseUrl', 'textModel', 'filmReviewModel', 'imageBackend', 'imageBaseUrl', 'imageModel', 'comicVisionModel', 'comicEditModel', 'imageHost', 'imagePort', 'comfyImageModel', 'videoBaseUrl', 'videoModel', 'videoBackend', 'h3RenderHost', 'h3RenderPort', 'h3EncodeHost', 'h3EncodePort', 'h3RestartScript', 'upscaleHost', 'rifeHost', 'rifeDevice', 'minimaxBaseUrl']
        for (const field of ['baseUrl', 'imageBaseUrl', 'videoBaseUrl']) {
          if (data[field]) {
            try { require('../ai.cjs').endpoint(data[field], '') } catch (error) { throw failure(error.message, 422) }
          }
        }
        if (data.minimaxBaseUrl) {
          try { normalizeMinimaxBaseUrl(data.minimaxBaseUrl) } catch (error) { throw failure(error.message, 422) }
        }
        const next = localConfig({ ...settings(), ...Object.fromEntries(allowed.filter((key) => key in data).map((key) => [key, String(data[key] ?? '').trim()])) })
        if ('voiceHost' in data || 'voiceModel' in data) {
          const voiceHost = data.voiceHost ?? next.voiceHost
          const voiceModel = data.voiceModel ?? next.voiceModel
          if (voiceHost === '' && process.platform !== 'darwin') next.voiceHost = ''
          else Object.assign(next, voice.connection({voiceHost,voiceModel}))
        }
        if ('upscaleModel' in data) {
          if (!upscaleModels.includes(data.upscaleModel)) throw failure('请选择有效的超分模型', 422)
          next.upscaleModel = data.upscaleModel
        }
        if ('vgenvTier' in data) {
          if (!vgenvTiers.some((option) => option.value === data.vgenvTier)) throw failure('请选择有效的 vgenv 视频档位', 422)
          next.vgenvTier = data.vgenvTier
        }
        if ('useMinimaxIr' in data) next.useMinimaxIr = Boolean(data.useMinimaxIr)
        next.imageBackend = next.imageBackend === 'comfyui' ? 'comfyui' : 'openai'
        if (next.imageHost && !validUpscaleHost(next.imageHost)) throw failure('请输入有效的图像 SSH 主机名', 422)
        if (next.imagePort != null && next.imagePort !== '') {
          const portNum = Number(next.imagePort)
          if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) throw failure('请输入有效的图像 ComfyUI 端口', 422)
          next.imagePort = portNum
        }
        const sameTextModel = next.baseUrl === settings().baseUrl && next.textModel === settings().textModel
        next.textReasoningEffort = validateTextReasoningEffort(data.textReasoningEffort ?? (sameTextModel ? next.textReasoningEffort : '') ?? '')
        try { validateConfig(next) } catch (error) { throw failure(error.message, 422) }
        if (!['local', 'remote'].includes(next.rifeDevice ?? 'local')) throw failure('请选择补帧设备', 422)
        if (next.rifeDevice === 'remote' && !validUpscaleHost(next.rifeHost)) throw failure('请输入有效的补帧 SSH 主机名', 422)
        if (next.upscaleHost && !validUpscaleHost(next.upscaleHost)) throw failure('请输入有效的超分 SSH 主机名', 422)

        next.h3LocalBackend = isLocal(next) ? next.videoBackend : localVideoConfig().videoBackend
        const raw = await vault.load()
        const keys = indexKeys(raw, settings())
        let changed = Boolean(raw.apiKey || raw.imageApiKey)
        for (const field of Object.values(providerKeys)) {
          if (typeof data[field] !== 'string' || !data[field].trim()) continue
          const name = field === 'apiKey' ? slot(field, next.baseUrl)
            : field === 'imageApiKey' ? slot(field, next.imageBaseUrl || next.baseUrl) : field
          if (!name) throw failure('保存密钥前请填写接口地址', 422)
          keys[name] = data[field].trim()
          changed = true
        }
        // A quick switch may leave drafts for several providers in one save.
        for (const [field, drafts] of [['apiKey', data.textKeys], ['imageApiKey', data.imageKeys]]) {
          if (!drafts || typeof drafts !== 'object') continue
          for (const [origin, value] of Object.entries(drafts)) {
            if (typeof value !== 'string' || !value.trim()) continue
            try { require('../ai.cjs').endpoint(origin, '') } catch (error) { throw failure(error.message, 422) }
            keys[slot(field, origin)] = value.trim()
            changed = true
          }
        }
        if (changed) await vault.save(keys)
        store.put('settings', { id: 'desktop-settings', ...next })
        return { saved: true, ...keyState(activeKeys(keys, next)) }
      }
    }
    if (p === '/api/local/settings/key' && method === 'POST') {
      if (data.kind === 'voice' || !Object.hasOwn(providerKeys, data.kind)) throw failure('无效的密钥类型', 422)
      const keys = activeKeys(await vault.load(), settings())
      const field = providerKeys[data.kind]
      const scoped = data.kind === 'text' || data.kind === 'image'
      const key = keys[scoped && typeof data.baseUrl === 'string' ? slot(field, data.baseUrl) : field]
      if (!key) throw failure('还没有保存 API Key', 404)
      return { key }
    }
    if (p === '/api/local/h3-machines' && method === 'GET') return { items: await h3.machineStatus(localConfig(settings())) }
    if (p === '/api/local/h3-machines/start' && method === 'POST') {
      const config = localConfig(settings())
      if (!isLocal(config)) throw failure('请先选择本地 ComfyUI 模式', 422)
      try { await h3.startRender(config) } catch (error) { throw failure(error.message, 503) }
      return { started: true }
    }
    if (p === '/api/local/windows-update' && method === 'GET' && checkUpdate) {
      try { return await checkUpdate() } catch { throw failure('暂时无法检查更新，请稍后重试', 502) }
    }
    if (p === '/api/local/storage' && method === 'GET') return { ...await storage.report(), performance: performanceSnapshot?.(), queue: scheduler.status() }
    if (p === '/api/local/storage/policy' && method === 'PUT') return storage.save(data)
    if (p === '/api/local/storage/clean' && method === 'POST') return storage.clean(data)
    if (p === '/api/local/storage/project-clean' && method === 'POST') {
      const result = await storage.cleanProject(data, (/** @type {string} */ projectId) => deleteProjectDocuments(store, projectId))
      const removed = new Set(result.removedNames || [])
      if (removed.size) {
        const media = store.list('media').filter(item => typeof item.url === 'string' && removed.has(path.basename(item.url)))
        store.transaction(() => { for (const item of media) store.delete(item.id) })
      }
      return { project: result.project, removed: result.removed, failed: result.failed, kept: result.kept, keptBytes: result.keptBytes }
    }
    if (p === '/api/local/info') return { directory, canCheckUpdate: Boolean(checkUpdate), version: require('../../package.json').version, projects: store.count('project'), media: store.count('media') }
    if (p === '/api/local/restore' && method === 'POST') {
      if (data.confirm !== true) throw failure('请确认导入备份，已有相同编号内容将被覆盖', 422)
      const backup = data.backup
      if (backup?.format !== 'framemark-desktop' || backup.version !== 1 || !Array.isArray(backup.documents) || !Array.isArray(backup.media) || backup.documents.length > 100000) throw failure('不是有效的帧章备份', 422)
      const kinds = new Set(['stage', 'stage-prefab', 'stage-asset', 'stage-version', 'retired-segment', 'segment-archived', 'project', 'episode', 'segment', 'cast', 'video', 'job', 'workbench', 'revision', 'character', 'character-version', 'scene', 'scene-version', 'style', 'style-version', 'media', 'film-asset', 'sound-asset', 'voice-work', 'voice-version', 'voice-clip', 'voice-speaker', 'voice-training', 'voice-choice', 'voice-material', 'profile', 'settings', 'template', 'cover', 'production-rules', 'creative-agent-chat'])
      for (const row of backup.documents) if (!kinds.has(row.kind) || typeof row.body?.id !== 'string' || row.body.id.length > 100 || row.body.apiKey || row.body.videoApiKey) throw failure('备份数据无效，未导入', 422)
      for (const row of backup.documents) {
        if (row.kind === 'creative-agent-chat' && (!Array.isArray(row.body.messages)
          || row.body.messages.some(/** @param {T.Message} message */ (message) => !message || typeof message.text !== 'string'
            || (message.actions && (!Array.isArray(message.actions) || message.actions.some((action) => !action?.id)))))) {
          throw failure('备份中的创作对话无效', 422)
        }
        if (row.kind !== 'production-rules' && row.body.id !== libraryId) continue
        if (row.kind !== 'production-rules' || row.body.id !== libraryId || !Number.isSafeInteger(row.body.revision) || row.body.revision < 1) {
          throw failure('备份中的制作规则库无效', 422)
        }
        row.body.rules = normalizeProductionRules(row.body.rules)
      }
      for (const item of backup.media) { if (!archives.mediaName(item.name) || typeof item.content !== 'string') throw failure('备份素材无效，未导入', 422) }
      for (const item of backup.media) await fsp.writeFile(path.join(directory, 'media', item.name), Buffer.from(item.content, 'base64'), { mode: 0o600 })
      const undo = await importMedia?.()
      try { store.transaction(() => { for (const row of backup.documents) store.put(row.kind, row.body, row.parent || null) }) }
      catch (error) { await undo?.(); throw error }
      frameLibrary.backfill()
      backfillScenes(store, domain)
      return { restored: true, documents: backup.documents.length }
    }
    if (p === '/api/local/models' && method === 'POST') return { models: await ai.models(await textConnection(data)) }
    if (p === '/api/local/test' && method === 'POST') {
      const connection = await textConnection(data)
      await ai.testText(connection).catch((error) => { throw failure(error.message, 502) })
      return { ok: true }
    }
    if (p === '/api/local/vgenv/test' && method === 'POST') {
      const key = (typeof data.vgenvApiKey === 'string' && data.vgenvApiKey.trim()) || await cloudKey(providerFor('vgenv'))
      await cloudH3.testVgenv(key).catch((error) => { throw failure(error.message, 502) })
      return { ok: true }
    }
    if (p === '/api/story/compshare-h3/provider') return { configured: false, enabled: false }
    if (p === '/api/story/ai-credentials') return { configured: Boolean(settings().videoModel), enabled: true, credential_mode: 'BYOK', validation_status: settings().videoModel ? 'CONFIGURED' : 'UNCONFIGURED' }
    if (p === '/api/story/wallet') return getProfile().wallet
    if (p === '/api/story/wallet/transactions') return []
    if (p === '/api/story/wallet/video-estimate') {
      const provider = cloudProviderForModel(data.modelName)
      if (provider) {
        const key = (await vault.load())[provider.key]
        const vgenv = provider.model.provider_key === 'vgenv'
        const allowed = vgenv && key && data.framePair === true && await cloudH3.framePairTiers(key, {
          resolution: String(data.resolution).toLowerCase(), duration: Number(data.durationSeconds),
          ratio: data.aspectRatio, combatEnhancement: data.combatEnhancement,
        })
        return {
          sufficient: Boolean(key), billing_mode: 'BYOK', provider_name: provider.model.display_name,
          ...(vgenv ? { model_tier: preferredVgenvTier() } : {}),
          ...(allowed ? { allowed_tiers: allowed } : {}),
        }
      }
      return { sufficient: true, billing_mode: data.modelName === h3ModelName ? 'LOCAL_H3' : 'BYOK', estimated_cost_cny: null, reserve_amount: null }
    }
    if (p === '/api/story/video-options') return videoModels(await vault.load())
    if (p === '/api/story/comic-options' && method === 'GET') return comicOptions()
    if (p === '/api/story/image-options') {
      const s = settings()
      const active = s.imageBackend === 'comfyui' ? (s.comfyImageModel || comfyImage.DEFAULT_COMFY_MODEL) : (s.imageModel || '')
      return { models: active ? [{ model_name: active, display_name: active }] : [], default_model: active }
    }
    if (p === '/api/story/style-presets') return presets
    if (p === '/api/story/bootstrap') return { activeEpisode: store.list('episode')[0] ? domain.episode(store.list('episode')[0].id) : null }
    return UNHANDLED
  }
}

module.exports = { createSettingsRoutes }
