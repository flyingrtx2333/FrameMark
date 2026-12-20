// @ts-check
/** @import * as T from '../services/types' */
const fsp = require('node:fs/promises')
const path = require('node:path')
const { cacheAccess } = require('../storage.cjs')
const { requireText } = require('../domain.cjs')

/** @param {T.LibraryRoutesDeps} deps */
function createLibraryRoutes({
  UNHANDLED,
  store,
  domain,
  directory,
  ffmpeg,
  filmAudioTypes,
  styleFamilies,
  selectedCastImage,
  updateEntity,
  job,
  projectVisualStyle,
  generateCharacterSheet,
  characterSourceImage,
  produceSceneImage,
  ai,
  upload,
  h3Asset,
  proxies,
  frameLibrary,
  storage,
  isClosing,
  failure,
}) {
  const sounds = require('./sound-library.cjs').createSoundLibrary({ store, domain, directory, ffmpeg, upload, failure, filmAudioTypes })
  return /** @param {string} method @param {URL} url @param {string} p @param {string[]} parts @param {T.Input} data */ async function handleLibraryRoute(method, url, p, parts, data, { response = undefined } = {}) {
    if (method === 'GET' && p === '/api/story/character-models') return require('./character-models.cjs').characterModels(store)
    if (method === 'POST' && p === '/api/story/character-models/retire-unbound')
      return require('./character-models.cjs').retireUnbound(store, data, failure, storage)
    if (method === 'POST' && parts.length === 5 && parts[2] === 'character-models' && parts[4] === 'consolidate')
      return require('./character-models.cjs').consolidate(store, parts[3], data, failure, storage)
    if (parts[2] === 'sound-library') return sounds(method, parts, data)
    if (p === '/api/story/characters' || p === '/api/story/scene-library' || p === '/api/story/style-library') {
      const kind = parts[2] === 'characters' ? 'character' : parts[2] === 'scene-library' ? 'scene' : 'style'
      if (method === 'POST') {
        const media = kind === 'scene' && data.referenceMediaId ? selectedCastImage({ faceMediaId: data.referenceMediaId }) : null
        return domain.createLibrary(kind, media ? { ...data, referenceUrl: media.url, imageStyle: media.image_style, sceneMethod: media.scene_method, sceneSource: media.scene_source } : data)
      }
      const items = domain.library(kind, url.searchParams.get('project_names_only') === 'true')
      return kind === 'style' ? items.map((style) => ({
        ...style, family: styleFamilies.get(style.preset_key),
      })) : items
    }
    if (method === 'GET' && p === '/api/story/characters/duplicates') {
      return require('../character-duplicates.cjs').findCharacterDuplicates(store, directory)
    }
    if (method === 'POST' && p === '/api/story/characters/merge') {
      return require('../character-duplicates.cjs').mergeCharacters(store, data, failure)
    }
    if (['characters', 'scene-library', 'style-library'].includes(parts[2]) && parts[3]) {
      const kind = parts[2] === 'characters' ? 'character' : parts[2] === 'scene-library' ? 'scene' : 'style'
      const id = parts[3]
      if (parts[4] === 'versions' && method === 'POST') return domain.version(kind, id, data)
      if (parts.length === 4 && method === 'PATCH') return updateEntity(kind, id, data)
      if (parts.length === 4 && method === 'DELETE') {
        domain.require(id, kind)
        for (const version of store.list(kind + '-version', id)) store.delete(version.id)
        store.delete(id)
        return { deleted: true }
      }
    }
    if (['character-versions', 'scene-versions', 'styles'].includes(parts[2])) {
      const kind = parts[2] === 'character-versions' ? 'character' : parts[2] === 'scene-versions' ? 'scene' : 'style'
      const id = parts[3]
      const version = domain.require(id, kind + '-version')
      const parent = version[kind + '_id']
      if (method === 'PATCH' && parts.length === 4) {
        if (version.status === 'LOCKED') throw failure('此版本已锁定，请创建新版本再修改', 409)
        return updateEntity(kind + '-version', id, data, parent)
      }
      if (method === 'DELETE' && parts.length === 4) {
        store.delete(id)
        return { deleted: true }
      }
      if (parts[4] === 'lock') {
        if (kind !== 'style' && !version.reference_url && !version.face_url) throw failure('请先上传或生成素材图片', 422)
        return store.put(kind + '-version', { ...version, status: 'LOCKED' }, parent)
      }
      if (parts[4] === 'generate' && method === 'POST') {
        return job(null, kind.toUpperCase() + '_IMAGE', async (_initial, update) => {
          const asset = store.get(parent)
          const prompt = version.identity_prompt || version.prompt || version.description || asset.description || asset.name
          if (kind === 'character') {
            const style = data.projectId ? projectVisualStyle(data.projectId) : version.image_style
            const media = await generateCharacterSheet(prompt, style, await characterSourceImage(version), update)
            const latest = store.get(id)
            if (isClosing() || latest?.updated_at !== version.updated_at) throw failure('角色版本已变化，请重试', 409)
            return store.put('character-version', { ...latest, face_url: media.url, full_body_url: media.full_body_url, image_style: style }, parent)
          }
          if (kind === 'scene') {
            const result = await produceSceneImage({
              projectId: data.projectId, name: version.name || asset.name, description: version.description || asset.description,
              instruction: [prompt, data.sceneContext].filter(Boolean).join('\n').slice(0, 7000),
              aspectRatio: version.aspect_ratio || asset.aspect_ratio || '16:9', timeOfDay: version.time_of_day,
              referenceVersionId: data.referenceVersionId || (version.status === 'LOCKED' && version.reference_url ? version.id : null),
              referenceMediaId: data.referenceMediaId, reuse: data.reuseReference === true,
            }, update)
            const latest = store.get(id)
            if (isClosing() || latest?.updated_at !== version.updated_at) throw failure('场景版本已变化，请重试', 409)
            const { reference_url, output_url, image_style, scene_method, scene_source, provider_prompt } = result
            return store.put('scene-version', { ...latest, reference_url, output_url, image_style, scene_method, scene_source, provider_prompt }, parent)
          }
          const media = await ai.image(prompt, { stage: '风格图生成' })
          return store.put(kind + '-version', { ...version, reference_url: media.url }, parent)
        })
      }
      if (parts[4] === 'ark-asset' && method === 'PUT') return store.put(kind + '-version', { ...version, ark_asset_id: requireText(data.assetId || data.arkAssetId, '方舟素材编号', 200) }, parent)
      if (parts[4] === 'ark-asset' && method === 'DELETE') return store.put(kind + '-version', { ...version, ark_asset_id: null }, parent)
    }
    if (p === '/api/story/media/uploads' && method === 'POST') return upload(data)
    if (p === '/api/story/media/preview-proxy' && method === 'POST') {
      if (!ffmpeg) throw failure('本地视频引擎未安装', 503)
      const { file } = h3Asset(data.url, 'video')
      const controller = new AbortController()
      if (response?.destroyed) controller.abort()
      else response?.once('close', () => controller.abort())
      const key = await cacheAccess(directory, () => proxies.get(file, controller.signal))
      return { url: key ? '/api/story/preview-proxies/' + key : null }
    }
    if (p === '/api/story/media/video-info' && method === 'GET') {
      if (!ffmpeg) throw failure('本地视频引擎未安装', 503)
      const { file } = h3Asset(url.searchParams.get('url'), 'video')
      if (!await fsp.access(file).then(() => true, () => false)) throw failure('视频素材不存在', 404)
      const info = await require('../film.cjs').probeMedia(ffmpeg, file, true)
      if (!info.width || !info.height) throw failure('无法读取视频参数', 422)
      const { size } = await fsp.stat(file)
      return { ...info, size, format: path.extname(file).slice(1).toUpperCase() }
    }
    if (parts[2] === 'media' && parts[4] === 'wash-tag' && parts.length === 5 && method === 'PATCH') {
      const media = domain.require(parts[3], 'media')
      if (!media.frame_library || !media.mime_type?.startsWith('image/') || typeof data.isWashed !== 'boolean') {
        throw failure('请选择分镜图并指定洗图标记', 422)
      }
      return store.put('media', { ...media, is_washed: data.isWashed })
    }
    if (p === '/api/story/assets/query' && method === 'POST') {
      const {category,limit=48,cursor,favorites} = data
      if (!['all','character','scene','frame','video'].includes(category) || !Number.isSafeInteger(limit) || limit < 1 || limit > 200 ||
          [data.projectId,data.keyword,data.sceneKey].some(value=>value!=null && typeof value !== 'string') ||
          (cursor != null && (typeof cursor.created !== 'string' || typeof cursor.id !== 'string')) ||
          (favorites != null && (!Array.isArray(favorites) || favorites.some(value=>typeof value !== 'string')))) {
        throw failure('素材筛选参数无效',422)
      }
      return frameLibrary.page(data)
    }
    if (p === '/api/story/assets') {
      const category = url.searchParams.get('category')
      const projectFilter = url.searchParams.get('project_id') || ''
      if (category === 'all' && url.searchParams.has('limit')) {
        const limit = Number(url.searchParams.get('limit'))
        const offset = Number(url.searchParams.get('offset'))
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) {
          throw failure('素材分页参数无效', 422)
        }
        return store.mediaPage(Math.min(limit, 200), offset)
      }
      let items
      if (category === 'shot-video') items = frameLibrary.list('video',projectFilter)
      else if (category === 'frame') items = frameLibrary.list('frame',projectFilter)
      else if (category === 'shot-image' || category === 'image-library') {
        const frames = [...frameLibrary.list('scene',projectFilter), ...frameLibrary.list('frame',projectFilter)]
        items = category === 'shot-image' ? frames : [...frameLibrary.list('character',projectFilter),
          ...frames.map(item=>'category' in item && item.category === 'frame' ? {...item,category:'storyboard'} : item)]
      } else items = store.list('media').filter(item=>!item.shot_image_preview)
      return { items, total: items.length }
    }
    return UNHANDLED
  }
}

module.exports = { createLibraryRoutes }
