// @ts-check
/** @import * as T from '../services/types' */
const { propImages } = require('../shot-props.cjs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { shotCastPatch } = require('./shot-cast.cjs')
const { snake, requireText, characterReferenceUrl } = require('../domain.cjs')
const { appendProductionRules } = require('../production-rules.cjs')
const { removeShotImageMention } = require('../shot-image-mention.mjs')

/** @param {T.SegmentsRoutesDeps} deps */
function createSegmentsRoutes({
  UNHANDLED,
  store,
  domain,
  directory,
  ffmpeg,
  types,
  ai,
  videoLocal: { h3Asset, nextVideoVersion, reviewCompletedCut },
  saveMedia,
  saveVideoTail,
  bindSceneReference,
  sceneVersionForImage,
  shotImageReferences,
  submitShotPost,
  submitShotRife,
  videoUpscaleInput,
  renderVideoUpscale,
  generateVideo,
  prepareVideoPrompt,
  shotSourcePrompt,
  shotReferenceImage,
  shotImageInput,
  shotCreativeContext,
  characterSourceImage,
  appendProjectStyle,
  bindGeneratedFrame,
  rulesFor,
  job,
  failure,
}) {
  return /** @param {string} method @param {URL} url @param {string[]} parts @param {T.Input} data */ async function handleSegmentsRoute(method, url, parts, data, { deferFrameBinding = false } = {}) {
    if (parts[2] !== 'segments') return UNHANDLED
    const id = parts[3]
    const segment = domain.require(id, 'segment')
    const suffix = parts[4]
    if (!suffix) {
      if (method === 'PATCH') return domain.saveSegment(id, data)
      if (method === 'DELETE') {
        store.delete(id)
        const remaining = store.list('segment', segment.episode_id).sort((a, b) => a.segment_index - b.segment_index)
        remaining.forEach((item, index) => domain.saveSegment(item.id, { segmentIndex: index + 1 }))
        return domain.episode(segment.episode_id)
      }
    }
    if (suffix === 'copy' && method === 'POST') return domain.newSegment(segment.episode_id, { afterSegmentId: id }, segment)
    if (suffix === 'wash-frame' && method === 'POST') {
      const media = h3Asset(data.url, 'image')
      const bytes = await fsp.readFile(media.file)
      const project = domain.project(segment.project_id)
      const ratio = project.aspect_ratio || '16:9'
      const size = ratio === '9:16' ? '1024x1536' : ratio === '1:1' ? '1024x1024' : '1536x1024'
      const washPrompt = '对参考图进行高清洗图重绘：严格保持原图的构图、机位、人物站位、外貌神态、服装道具与光影关系不变；彻底去除视频压缩伪影、运动模糊、涂抹感与噪点，恢复原生高清静图的皮肤质感、衣物纹理与清晰边缘。'
      const saved = await ai.image(washPrompt, {
        stage: '分镜洗图', size,
        references: [{ bytes, filename: path.basename(media.file), mimeType: types[media.extension] }],
        persist: /** @param {Uint8Array} outBytes @param {string} extension @param {string} type */ (outBytes, extension, type) => saveMedia(outBytes, extension, type, { is_washed: true }),
      })
      return { media: saved }
    }
    if (suffix === 'characters') {
      const visible = method === 'PUT'
      const castId = visible ? data.projectCharacterId : parts[5]
      if (visible && domain.require(castId, 'cast').project_id !== segment.project_id) throw failure('角色不属于当前项目', 422)
      return domain.saveSegment(id, shotCastPatch(segment, domain.excludedShotCharacters(segment), castId, visible))
    }
    if (suffix === 'scene') {
      if (data.mediaId) return store.transaction(() => bindSceneReference(segment, sceneVersionForImage(data.mediaId, segment)))
      return bindSceneReference(segment, data.sceneVersionId || null)
    }
    if (suffix === 'video-settings') {
      const before = segment.video_prompt || ''
      let prompt = data.useCurrentFrame === false ? removeShotImageMention(before) : before
      if (data.shotImageReferenceIds !== undefined) {
        data.shotImageReferenceIds = shotImageReferences(segment, data.shotImageReferenceIds).map((image) => image.media_id)
        const ids = new Set(data.shotImageReferenceIds)
        for (const image of shotImageReferences(segment)) {
          if (!ids.has(image.media_id)) prompt = removeShotImageMention(prompt, image.number)
        }
      }
      return domain.saveSegment(id, {
        ...(prompt !== before ? { videoPrompt: prompt } : {}),
        videoSettingsJson: { ...segment.video_settings, ...segment.video_settings_json, ...data, ...snake(data) },
      })
    }
    if (suffix === 'merge') {
      const items = store.list('segment', segment.episode_id).sort((a, b) => a.segment_index - b.segment_index)
      const index = items.findIndex((item) => item.id === id)
      const other = items[index + (data.direction === 'previous' ? -1 : 1)]
      if (!other) throw failure('没有可合并的相邻镜头')
      domain.saveSegment(other.id, {
        videoPrompt: [other.video_prompt, segment.video_prompt].join('\n'),
        durationSeconds: Math.min(15, other.duration_seconds + segment.duration_seconds),
      })
      store.delete(id)
      return domain.episode(segment.episode_id)
    }
    if (suffix === 'videos') {
      // Recheck the saved candidate only. An old repair token cannot authorize a new video.
      if (parts[6] === 'review' && method === 'POST') {
        const video = domain.require(parts[5], 'video')
        const { recheckToken, heldRepairToken } = require('../agent-video-review.cjs')
        const token = recheckToken(store, video) || (video.agent_review?.repairOf && heldRepairToken(store, video))
        if (video.segment_id !== id || video.status !== 'SUCCEEDED' || !token || token !== data.retryToken) throw failure('待审版本已改变', 409)
        const { reason, preflightFeedback, ...gate } = video.agent_review
        const pending = store.put('video', { ...video, agent_review: { ...gate, state: 'pending' },
          continuity_review: { status: 'pending', previous: video.continuity_review } }, id)
        void reviewCompletedCut(pending)
        return { status: 'pending' }
      }
      if (parts[6] === 'note' && method === 'PUT') {
        const video = domain.require(parts[5], 'video')
        if (video.segment_id !== id) throw failure('视频不属于该镜头', 422)
        if (typeof data.note !== 'string' || data.note.length > 200) throw failure('备注限 200 字', 422)
        // Keep notes separate so editing one never changes video order or generation state.
        const noteId = 'video-note:' + video.id
        const note = data.note.trim()
        if (note) store.put('video-note', { id: noteId, video_id: video.id, note }, id)
        else store.delete(noteId)
        return { note }
      }
      if (parts[6] === 'current' && method === 'PUT') {
        const video = domain.require(parts[5], 'video')
        if (video.segment_id !== id) throw failure('视频不属于该镜头', 422)
        if (!video.output_url || !['SUCCEEDED', 'STALE'].includes(video.status)) throw failure('当前版本还没有可播放的视频', 422)
        domain.saveSegment(id, { currentVideoId: video.id })
        return { ...video, is_current: true }
      }
      if (parts[6] === 'post' && method === 'POST') return submitShotPost(segment, parts[5], data)
      if (parts[6] === 'interpolate' && method === 'POST') return submitShotRife(segment.episode_id, { targets: [{ segmentId: id, videoId: parts[5] }], fps: data.fps }, data.historyOnly === true)
      if (parts[6] === 'upscale' && method === 'POST') {
        const { targetHeight = 1080 } = data
        const input = videoUpscaleInput(segment, parts[5], targetHeight)
        const active = store.list('job', segment.episode_id).find((item) => item.job_type === 'VIDEO_UPSCALE'
          && ['PENDING', 'RUNNING'].includes(item.status) && item.payload_json?.videoId === input.source.id
          && (item.payload_json.targetHeight ?? 1080) === targetHeight)
        if (active) return active
        if (store.list('job', segment.episode_id).some((item) => item.job_type === 'VIDEO_UPSCALE'
          && ['PENDING', 'RUNNING'].includes(item.status) && item.payload_json?.targets?.some(/** @param {T.TakeTarget} target */ (target) => target.videoId === input.source.id))) {
          throw failure('该视频正在超分', 409)
        }
        return job(segment.episode_id, 'VIDEO_UPSCALE', (_current, update) => renderVideoUpscale(input, targetHeight, update),
          { videoId: input.source.id, targetHeight })
      }
      if (parts[6] === 'edits' && method === 'POST') {
        const sourceVideo = domain.require(parts[5], 'video')
        if (sourceVideo.segment_id !== id) throw failure('视频不属于该镜头', 422)
        if (!sourceVideo.output_url || !['SUCCEEDED', 'STALE'].includes(sourceVideo.status)) throw failure('当前版本还没有可剪辑的视频', 422)
        const editMode = data.mode === 'KEEP_RANGE' ? 'KEEP_RANGE' : 'REMOVE_RANGE'
        const { file } = h3Asset(sourceVideo.output_url, 'video')
        const probed = ffmpeg ? await require('../film.cjs').probeMedia(ffmpeg, file).catch(/** @returns {null} */ () => null) : null
        const totalDuration = Math.max(0.1, probed?.duration || Number(sourceVideo.duration_seconds) || Number(segment.duration_seconds) || 5)
        const start = Number(data.startSeconds)
        const end = Number(data.endSeconds)
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > totalDuration + 0.05) throw failure('剪辑时间区间无效', 422)
        const clampedEnd = Math.min(end, totalDuration)
        const outputDuration = editMode === 'KEEP_RANGE' ? (clampedEnd - start) : (totalDuration - (clampedEnd - start))
        if (outputDuration < 0.2) throw failure('剪辑后视频时长过短', 422)
        const roundedDuration = Math.max(0.1, Math.round(outputDuration * 100) / 100)
        return job(segment.episode_id, 'VIDEO_EDIT', async (_current, update) => {
          update({ progress: 20, message: '正在剪辑视频片段' })
          const { bytes, durationSeconds } = await require('../film.cjs').editVideoClip({ filename: file, mode: editMode, startSeconds: start, endSeconds: clampedEnd, totalDuration, directory, ffmpeg })
          update({ progress: 75, message: '正在保存剪辑版本' })
          const media = await saveMedia(bytes, '.mp4', 'video/mp4')
          const lastFrameUrl = await saveVideoTail(media.url)
          const finalDuration = Math.max(0.1, Math.round((durationSeconds || roundedDuration) * 100) / 100)
          const editedVideo = store.transaction(() => {
            const versionNo = nextVideoVersion(id)
            const saved = store.put('video', {
              segment_id: id,
              episode_id: segment.episode_id,
              project_id: segment.project_id,
              status: 'SUCCEEDED',
              output_url: media.url,
              duration_seconds: finalDuration,
              version_no: versionNo,
              prompt: sourceVideo.prompt || segment.video_prompt || '',
              model_name: sourceVideo.model_name || '',
              aspect_ratio: sourceVideo.aspect_ratio || domain.project(segment.project_id).aspect_ratio,
              resolution: sourceVideo.resolution || '480p',
              billing_mode: 'LOCAL',
              ...(lastFrameUrl ? { last_frame_url: lastFrameUrl } : {}),
              edit: { mode: editMode, source_video_id: sourceVideo.id, start_seconds: start, end_seconds: clampedEnd },
            }, id)
            domain.saveSegment(id, { currentVideoId: saved.id, status: 'READY' })
            return saved
          })
          return { video_id: editedVideo.id, output_url: editedVideo.output_url, duration_seconds: editedVideo.duration_seconds }
        })
      }
      if (method === 'GET') {
        const notes = new Map(store.list('video-note', id).map((item) => [item.video_id, item.note]))
        return store.list('video', id).map((item) => ({ ...item, version_note: notes.get(item.id) || '', is_current: segment.current_video_id === item.id }))
      }
      if (method === 'POST') return generateVideo(id, data)
    }
    if (suffix === 'video-prompt-preview' && method === 'POST') return prepareVideoPrompt(segment, data)
    if (suffix === 'video-prompt-optimize' && method === 'POST') return prepareVideoPrompt(segment, data, true)
    if (suffix === 'external-videos' && method === 'PUT') {
      if (!store.list('media').some((item) => item.url === data.outputUrl && item.mime_type.startsWith('video/'))) throw failure('请选择本机已导入的视频')
      const video = store.put('video', {
        segment_id: id, episode_id: segment.episode_id, project_id: segment.project_id, status: 'SUCCEEDED',
        output_url: data.outputUrl, duration_seconds: Number(data.durationSeconds) || segment.duration_seconds,
        version_no: nextVideoVersion(id), model_name: '本机导入', aspect_ratio: domain.project(segment.project_id).aspect_ratio, billing_mode: 'LOCAL',
      }, id)
      domain.saveSegment(id, { currentVideoId: video.id, status: 'READY' })
      return video
    }
    if (suffix === 'reference-video-clip' && method === 'POST') {
      const sourceVideo = data.sourceVideoId ? domain.require(data.sourceVideoId, 'video') : null
      const sourceAsset = data.sourceAssetId ? domain.require(data.sourceAssetId, 'media') : null
      const start = Number(data.startSeconds)
      const duration = Number(data.endSeconds) - start
      if (!Number.isFinite(start) || start < 0 || !Number.isFinite(duration) || duration <= 0 || duration > 15) {
        throw failure('请选择不超过 15 秒的视频参考片段', 422)
      }
      const { file } = h3Asset(sourceVideo?.output_url || sourceAsset?.url, 'video')
      const bytes = await require('../film.cjs').referenceVideo({ filename: file, start, duration, directory, ffmpeg })
      const clip = await saveMedia(bytes, '.mp4', 'video/mp4')
      return store.put('media', {
        ...clip, duration_seconds: duration, source_video_id: sourceVideo?.id,
        source_asset_id: sourceAsset?.id, label: '视频参考',
      })
    }
    if (['regenerate', 'regenerate-chain'].includes(suffix) && method === 'POST') {
      const edit = data.referencePurpose === 'edit'
      const source = edit ? '' : shotSourcePrompt(segment, data.sourcePrompt)
      const instruction = typeof data.instruction === 'string' && data.instruction.trim() ? requireText(data.instruction, '画面要求', 2000) : ''
      if (data.useInstructionOnly === true && !instruction) throw failure('请填写画面要求', 422)
      const reference = shotReferenceImage(data.referenceAssetId)
      const editReference = edit ? shotReferenceImage(data.editReferenceAssetId) : null
      const sceneReference = shotReferenceImage(data.sceneReferenceAssetId)
      if (edit && (!reference || !instruction)) throw failure('微调分镜图需要底图和修改内容', 422)
      if (editReference?.id && editReference.id === reference.id) throw failure('请选择不同的底图和内容参考图', 422)
      const hasSelectedCast = Array.isArray(data.characterIds)
      const shot = hasSelectedCast ? domain.segment({ ...segment, character_ids: data.characterIds }) : domain.segment(segment, source)
      const characterReferences = data.referenceMode === 'VIDEO' ? [] : shot.characters.filter((character) =>
        character.role_type !== 'EXTRA' && characterReferenceUrl(character)
        && (!edit || (hasSelectedCast && data.characterIds.includes(character.id))))
      const props = edit || data.referenceMode === 'VIDEO' ? [] : propImages(store, shot)
      const inputImages = [...new Map([reference, editReference, sceneReference, ...props.map(p => shotReferenceImage(p.mediaId))]
        .filter(Boolean).map((image) => [image.id, image])).values()]
      if (characterReferences.length + inputImages.length > 16) throw failure('分镜图最多支持 16 张参考图', 422)
      const ratio = domain.project(segment.project_id).aspect_ratio
      const size = ratio === '9:16' ? '1024x1536' : ratio === '1:1' ? '1024x1024' : '1536x1024'
      const rules = rulesFor('storyboard', source, segment)
      const castLabel = /** @param {T.Cast} character */ (character) => {
        const role = data.characterNames?.[character.id]
        return role && [character.extracted_name, character.library_name, ...(character.aliases || [])].includes(role) ? role : character.extracted_name
      }
      const scenePosition = inputImages.findIndex((image) => image.id === sceneReference?.id) + 1
        + (edit ? 0 : characterReferences.length)
      const sceneCue = sceneReference && `第 ${scenePosition} 张图提供空间布局和陈设位置。按本镜要求选择可见的墙面和物件，按本镜的光源和明暗关系绘制。`
      const referencePosition = characterReferences.length + 1
      const referenceCue = reference && (data.referencePurpose === 'scene'
        ? `第 ${referencePosition} 张附图用于延续环境、建筑布局和光线。景别、构图、角色站位和动作按当前镜头及补充要求绘制。`
        : data.referencePurpose === 'composition'
          ? `第 ${referencePosition} 张附图${reference.id === sceneReference?.id ? '也用于' : '只用于'}读取本镜要求沿用的站位或构图。已指定的机位、出镜角色、动作与光线按本镜的画面要求绘制。`
          : data.referencePurpose === 'appearance'
            ? `第 ${referencePosition} 张附图只提供质感依据：参考实际曝光、明暗层次、表面反光与光学表现。建筑布局、人物、机位和动作按本镜及场景参考；每个角色保留自身画风。`
            : `参照第 ${referencePosition} 张附图的空间结构、景别、构图和光线。角色外貌和服装按各自的角色参考图及本镜设定绘制。`)
      const propCues = props.map(prop => {
        const position = characterReferences.length + inputImages.findIndex(image => image.id === prop.mediaId) + 1
        return '第 ' + position + ' 张图提供道具「' + prop.name + '」的轮廓、材质与标识，按本镜视角和光线呈现。'
      })
      const opening = [
        `生成一张 ${ratio || '16:9'} 的电影静帧，单一构图铺满画面。按静帧要求选定一个瞬间，未指定时用镜头的起始画面。`,
        shotCreativeContext(shot, source, characterReferences),
        ...characterReferences.map((character, index) =>
          `第 ${index + 1} 张参考图：${character.extracted_name}${character.look_name ? `（${character.look_name}）` : ''}。保留此角色的五官、发型、体型、服装和配饰，按本镜重画姿态、背景和光线。`),
        referenceCue,
        sceneCue,
        ...propCues,
        instruction && `本帧的画面要求：${instruction}`,
        characterReferences.length && '参照角色图还原固定外观和服装。以本镜明确要求的道具、状态变化、入画字样和细节为准。',
        hasSelectedCast && `本帧出镜的项目角色：${shot.characters.map((character) => character.extracted_name).join('、') || '无'}。其余项目角色留在画外。`,
      ].filter(Boolean).join('\n')
      const prompt = edit ? [
        '对第 1 张图做局部编辑。保留底图其余部分的机位、构图、人物站位与姿势、背景、光线和画风。',
        editReference && '第 2 张图是指定区域的内容参考。按下方要求将内容应用到第 1 张图的指定区域，保留第 1 张图的画面边界、视角和其余内容。',
        sceneCue,
        instruction,
        ...characterReferences.map((character, index) => `第 ${index + inputImages.length + 1} 张图提供新增角色 ${castLabel(character)} 的外貌与服装。`),
      ].filter(Boolean).join('\n') : data.useInstructionOnly === true
        ? [appendProjectStyle(instruction, segment.project_id),
          ...characterReferences.map((character, index) => `第 ${index + 1} 张图提供${castLabel(character)}的身份、外形与服装设计。角色画法按本帧明确要求，未另行指定时沿用定装；材质、姿态和照明按本帧及质感参考绘制，不继承定装图中不符要求的表面质感。背景及其他人物的画风分别按画面要求。`),
          referenceCue, sceneCue, ...propCues].filter(Boolean).join('\n')
        : `${appendProductionRules(opening, rules)}\n\n最终画面只呈现所选瞬间的可见内容，保留场景和衣物本身的文字。去掉分格、动作连环示意、边框、镜头编号、时间码、标题、字幕及制作说明。`
      const append = data.append === true
      const inProgress = store.list('job', segment.episode_id).some((item) => item.job_type === 'STORYBOARD_FIRST_FRAME'
        && item.payload_json?.segment_id === id && ['PENDING', 'RUNNING'].includes(item.status)
        && (!append || item.payload_json.append !== true))
      if (inProgress) throw failure('当前分镜图正在生成', 409)
      const expectedUrl = append ? undefined : segment.frame_url || ''
      return job(segment.episode_id, 'STORYBOARD_FIRST_FRAME', async (_task,_update,signal) => {
        const references = await Promise.all(characterReferences.map(characterSourceImage))
        const inputs = await Promise.all(inputImages.map(shotImageInput))
        const media = await ai.image(prompt, {
          stage: '分镜图生成', size,
          references: edit ? [...inputs, ...references] : [...references, ...inputs],
          persist: deferFrameBinding ? /** @type {typeof saveMedia} */ ((bytes, extension, type) => saveMedia(bytes, extension, type, { shot_image_preview: true })) : undefined,
        })
        signal.throwIfAborted()
        if (!deferFrameBinding) bindGeneratedFrame(segment.episode_id, id, media.id, { append, expectedUrl })
        return { id: media.id, url: media.url }
      }, {
        segment_id: id, reference_asset_id: reference?.id || null, prompt,
        ...(editReference ? { edit_reference_asset_id: editReference.id } : {}),
        ...(sceneReference ? { scene_reference_asset_id: sceneReference.id } : {}),
        ...(deferFrameBinding ? { deferred_frame_binding: true, expected_frame_url: expectedUrl } : {}),
        ...(data.referencePurpose ? { reference_purpose: data.referencePurpose } : {}),
        ...(append ? { append: true } : {}),
        character_references: characterReferences.map((character) => ({
          character_id: character.id,
          version_id: character.character_version_id,
          url: characterReferenceUrl(character),
        })),
      })
    }
    if (suffix === 'approve-frame') return domain.saveSegment(id, { status: 'APPROVED' })
    if (suffix === 'reference-videos' || suffix === 'continuity-videos') {
      const projectFilter = url.searchParams.get('project_id')
      const activeProjectFilter = projectFilter && projectFilter !== '__all__' ? projectFilter : ''
      const keywordFilter = (url.searchParams.get('keyword') || '').trim().toLowerCase()
      const episodeShots = store.list('segment', segment.episode_id).sort((a, b) => a.segment_index - b.segment_index)
      const currentPos = episodeShots.findIndex((item) => item.id === segment.id)
      const previousShot = currentPos > 0 ? episodeShots[currentPos - 1] : null
      const items = store.list('video')
        .filter((item) => item.status === 'SUCCEEDED' && item.output_url)
        .filter((item) => !activeProjectFilter || item.project_id === activeProjectFilter)
        .map((item) => {
          const shot = item.segment_id ? store.get(item.segment_id) : null
          const sourceEpisode = (item.episode_id || shot?.episode_id) ? store.get(item.episode_id || shot?.episode_id) : null
          const sourceProject = item.project_id ? store.get(item.project_id) : null
          const label = shot ? `镜头 ${shot.segment_index}` : String(item.prompt || '快速生成').slice(0, 24)
          return {
            ...item,
            source_type: 'VIDEO',
            url: item.output_url,
            label,
            title: item.prompt || '',
            project_title: sourceProject?.title || '',
            source_project_title: sourceProject?.title || '',
            source_segment_index: shot?.segment_index || '',
            source_episode_no: sourceEpisode?.episode_no || '',
            is_current: Boolean(shot && shot.current_video_id === item.id),
            thumbnail_url: item.thumbnail_url || shot?.frame_url || '',
            is_default_previous: Boolean(previousShot && item.segment_id === previousShot.id && previousShot.current_video_id === item.id),
          }
        })
        .filter((item) => !keywordFilter || [item.prompt, item.label, item.project_title].some((text) => String(text || '').toLowerCase().includes(keywordFilter)))
      return { items }
    }
    return UNHANDLED
  }
}

module.exports = { createSegmentsRoutes }
