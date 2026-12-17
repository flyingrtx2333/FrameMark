// @ts-check
/** @import * as T from './types' */
const fsp = require('node:fs/promises')
const path = require('node:path')
const { requireText } = require('../domain.cjs')
const { rifeRates } = require('../film-target.mjs')
const { planShotPost } = require('../agent-shot-post.cjs')
const { readLightCut } = require('../film-light-cut.cjs')
const { readPost, activePost } = require('../film-post.mjs')
const { defaultUpscaleHost, upscaleVideo, validUpscaleHost } = require('../video-upscale.cjs')
const { parseSubRip, serializeSubRip, planSubtitleEdits } = require('../subtitle-cues.cjs')

/** @param {T.FilmPostJobsDeps} deps */
function createFilmPostJobs({
  store,
  domain,
  directory,
  ffmpeg,
  failure,
  settings,
  isClosing,
  mediaController,
  saveMedia,
  saveVideoTail,
  nextVideoVersion,
  h3Asset,
  job,
  writeDirection,
  reviewCandidate,
  getAgent,
}) {
  /** @param {T.Shot} segment @param {string} videoId */
  function shotVideoFile(segment, videoId) {
    const source = domain.require(videoId, 'video')
    if (source.segment_id !== segment.id) throw failure('视频不属于该镜头', 422)
    if (!source.output_url || !['SUCCEEDED', 'STALE'].includes(source.status)) throw failure('请选择可播放的视频', 422)
    return { source, file: h3Asset(source.output_url, 'video').file }
  }

  /** @param {T.Shot} segment @param {string} videoId @param {number} targetHeight */
  function videoUpscaleInput(segment, videoId, targetHeight) {
    if (![768, 1080].includes(targetHeight)) throw failure('请选择 768P 或 1080P', 422)
    return shotVideoFile(segment, videoId)
  }

  /** @param {T.ShotTake} input */
  async function saveShotTake({ segment, source, output, duration, edit, adopt = false, review = false }) {
    const media = await saveMedia(await fsp.readFile(output), '.mp4', 'video/mp4')
    const tail = await saveVideoTail(media.url)
    if (isClosing()) return
    return store.transaction(() => {
      const latest = domain.require(segment.id, 'segment')
      if (latest.episode_id !== segment.episode_id || store.get(source.id)?.output_url !== source.output_url) {
        throw failure('原镜头视频已变更', 409)
      }
      // A later manual version choice takes precedence over a background render.
      const adopted = adopt && latest.current_video_id === source.id
      const saved = store.put('video', {
        segment_id: segment.id, episode_id: segment.episode_id, project_id: segment.project_id,
        status: 'SUCCEEDED', output_url: media.url, last_frame_url: tail, version_no: nextVideoVersion(segment.id),
        duration_seconds: source.duration_seconds, actual_duration_seconds: duration,
        prompt: source.prompt, source_prompt: source.source_prompt, model_name: source.model_name,
        reference_assets_json: source.reference_assets_json,
        aspect_ratio: source.aspect_ratio, resolution: source.resolution, billing_mode: 'LOCAL',
        candidate_only: !adopted, comparison_video_id: source.id,
        ...(review ? { appearance_review: { verdict: 'pending' } } : {}),
        edit: { source_video_id: source.id, source_version: source.version_no, ...edit },
      }, segment.id)
      if (adopted) domain.saveSegment(segment.id, { currentVideoId: saved.id })
      return { saved, adopted }
    })
  }

  function rifeRemote() {
    const config = settings()
    if (config.rifeDevice !== 'remote') return null
    if (!validUpscaleHost(config.rifeHost)) throw failure('请在 AI 接口中设置补帧 SSH 主机', 422)
    return { host: config.rifeHost, signal: mediaController.signal }
  }

  /** @param {T.TakeTarget} input @param {number} fps @param {ReturnType<typeof rifeRemote>} remote @param {(time: number) => void} onTime */
  async function renderShotRife({ segmentId, videoId, historyOnly }, fps, remote, onTime) {
    const segment = domain.require(segmentId, 'segment')
    if (!historyOnly && segment.current_video_id !== videoId) return { skipped: true }
    const { source, file } = shotVideoFile(segment, videoId)
    const film = require('../film.cjs')
    const info = await film.probeMedia(ffmpeg, file, true)
    if (info.fps >= fps) return { skipped: true }
    const temp = await fsp.mkdtemp(path.join(directory, 'rife-'))
    try {
      const output = path.join(temp, 'output.mp4')
      const rendered = await film.renderRifeTake({ filename: file, output, fps, ffmpeg, info, onTime, remote })
      if (isClosing()) return
      const take = await saveShotTake({
        segment, source, output, duration: rendered.duration, adopt: !historyOnly,
        edit: { mode: 'RIFE', model: 'RIFE 4.6', ...rendered },
      })
      if (!take) return
      const { saved, adopted } = take
      return { segmentId, video_id: saved.id, output_url: saved.output_url, version: saved.version_no, adopted, ...rendered }
    } finally {
      await fsp.rm(temp, { recursive: true, force: true })
    }
  }

  /**
   * @param {string} episodeId
   * @param {T.RifeRequest} input
   */
  function submitShotRife(episodeId, { targets, fps }, historyOnly = false) {
    if (!rifeRates.includes(fps)) throw failure('补帧仅支持 48 或 60 FPS', 422)
    if (!Array.isArray(targets) || !targets.length) throw failure('请选择需要补帧的分镜', 422)
    const unique = new Map()
    for (const target of targets) {
      const segment = domain.require(target?.segmentId, 'segment')
      if (segment.episode_id !== episodeId) throw failure('镜头不在当前剧集中', 422)
      if (historyOnly) shotVideoFile(segment, target.videoId)
      else if (!target.videoId || segment.current_video_id !== target.videoId) throw failure('分镜已切换版本，请刷新后重试', 409)
      unique.set(segment.id, { segmentId: segment.id, videoId: target.videoId, ...(historyOnly ? { historyOnly: true } : {}) })
    }
    const items = [...unique.values()]
    const active = store.list('job', episodeId).find((item) => item.job_type === 'VIDEO_EDIT'
      && item.payload_json?.mode === 'RIFE' && ['PENDING', 'RUNNING'].includes(item.status))
    if (active) {
      if (active.payload_json.fps === fps && JSON.stringify(active.payload_json.targets) === JSON.stringify(items)) return active
      throw failure('本集正在补帧', 409)
    }
    const remote = rifeRemote()
    const total = items.length
    return job(episodeId, 'VIDEO_EDIT', async (_current, update) => {
      const results = []
      const failures = []
      let skipped = 0
      for (const [index, item] of items.entries()) {
        if (isClosing()) return
        let last = -1
        const onTime = /** @param {number} fraction */ (fraction) => {
          const percent = Math.min(99, Math.round(fraction * 100))
          if (percent <= last) return
          last = percent
          update({
            progress: Math.floor((100 * index + percent) / total),
            clip_progress: percent,
            current_segment_id: item.segmentId,
            current_video_id: item.videoId,
            message: `补帧至 ${fps} FPS · ${index + 1}/${total} · ${remote?.host || '本机'}`,
          })
        }
        onTime(0)
        try {
          const result = await renderShotRife(item, fps, remote, onTime)
          if (isClosing()) return
          if (result.skipped) skipped++
          else results.push(result)
        } catch (error) {
          failures.push({ segmentId: item.segmentId, error: error.message })
        }
        update({ completed_count: index + 1, failed_count: failures.length, skipped_count: skipped })
      }
      if (!results.length && failures.length) throw failure(failures[0].error)
      return total === 1 && results.length ? results[0] : { results, failures, skipped, fps }
    }, { mode: 'RIFE', targets: items, fps, device: remote ? 'remote' : 'local', host: remote?.host })
  }

  /** @param {T.Shot} segment @param {string} videoId @param {T.Input} data */
  function submitShotPost(segment, videoId, data) {
    const { source, file } = shotVideoFile(segment, videoId)
    const manual = readPost(data.post)
    const lightCut = readLightCut(data.lightCut)
    if (data.post != null && !activePost(manual)) throw failure('请选择后期效果', 422)
    if (manual && lightCut) throw failure('请分开应用调色和蓝光转场', 422)
    const instruction = manual || lightCut ? '' : requireText(data.instruction, '后期要求', 2000)
    return job(segment.episode_id, 'VIDEO_EDIT', async (_current, update) => {
      update({ progress: 5, message: lightCut ? '正在处理切点' : '正在分析光影与焦点' })
      const { post, note } = lightCut
        ? { note: '蓝光转场' }
        : manual
          ? { post: manual }
          : await planShotPost({ filename: file, ffmpeg, video: source, shot: segment, instruction, writeDirection })
      const temp = await fsp.mkdtemp(path.join(directory, 'post-'))
      try {
        const output = path.join(temp, 'graded.mp4')
        update({ progress: 25, message: '正在渲染后期版' })
        const rendered = await require('../film.cjs').renderPostTake({
          filename: file, output, post, lightCut, ffmpeg,
          onTime: /** @param {number} t */ (t) => update({ progress: 25 + Math.min(70, Math.round(t * 70)) }),
        })
        if (isClosing()) return
        const take = await saveShotTake({
          segment, source, output, duration: rendered.duration, review: !manual,
          edit: { mode: 'POST', post, note, instruction, ...(lightCut && { lightCut }) },
        })
        if (!take) return
        const { saved } = take
        if (!manual) void reviewCandidate(saved)
        return { video_id: saved.id, output_url: saved.output_url, version: saved.version_no, note }
      } finally {
        await fsp.rm(temp, { recursive: true, force: true })
      }
    }, { videoId, mode: 'POST' })
  }

  /** @param {T.UpscaleInput} input @param {number} targetHeight @param {T.Progress} update */
  async function renderVideoUpscale({ source, file }, targetHeight, update, adopt = false) {
    const temp = await fsp.mkdtemp(path.join(directory, 'upscale-'))
    try {
      const output = path.join(temp, 'output.mp4')
      const host = settings().upscaleHost || defaultUpscaleHost
      const result = await upscaleVideo({
        host, model: settings().upscaleModel, source: file, output, targetHeight,
        onProgress: update, signal: mediaController.signal,
      })
      if (isClosing()) return
      const media = await saveMedia(await fsp.readFile(output), '.mp4', 'video/mp4')
      return store.transaction(() => {
        const segment = domain.require(source.segment_id, 'segment')
        const saved = store.put('video', {
          segment_id: segment.id, episode_id: segment.episode_id, project_id: segment.project_id,
          status: 'SUCCEEDED', output_url: media.url, duration_seconds: source.duration_seconds,
          version_no: nextVideoVersion(segment.id), prompt: source.prompt, model_name: source.model_name,
          aspect_ratio: source.aspect_ratio, resolution: `${targetHeight}p`, billing_mode: 'LOCAL',
          upscale: { source_video_id: source.id, ...result },
        }, segment.id)
        if (adopt && segment.current_video_id === source.id) domain.saveSegment(segment.id, { currentVideoId: saved.id })
        return { ...result, video_id: saved.id, output_url: media.url }
      })
    } finally {
      await fsp.rm(temp, { recursive: true, force: true })
    }
  }

  /**
   * @param {import('../../shared/types/domain.d.ts').EpisodeView} episode
   * @param {T.UpscaleRequest} input
   */
  function submitVideoUpscale(episode, { targets, targetHeight, adopt, chatId }) {
    if (!Array.isArray(targets) || !targets.length || targets.length > 200
      || new Set(targets.map((item) => item?.segmentId)).size !== targets.length) {
      throw failure('请选择要超分的镜头视频', 422)
    }
    const inputs = targets.map((item) => {
      const segment = domain.require(item?.segmentId, 'segment')
      if (segment.episode_id !== episode.id) throw failure('镜头不在当前剧集中', 422)
      return videoUpscaleInput(segment, item.videoId, targetHeight)
    })
    if (store.list('job', episode.id).some((item) => item.job_type === 'VIDEO_UPSCALE' && ['PENDING', 'RUNNING'].includes(item.status))) {
      throw failure('当前剧集已有超分任务', 409)
    }
    return store.transaction(() => {
      const task = job(episode.id, 'VIDEO_UPSCALE', async (_initial, update) => {
        const results = []
        const failures = []
        const total = inputs.length
        for (const [index, input] of inputs.entries()) {
          if (isClosing()) return
          const segmentId = input.source.segment_id
          update({ current_segment_id: segmentId, message: '等待超分', progress: Math.round(index * 100 / total) })
          try {
            const result = await renderVideoUpscale(input, targetHeight, (patch) => update({
              ...patch, progress: Math.round((index * 100 + patch.progress) / total),
            }), adopt === true)
            if (!result) return
            results.push({ segmentId, ...result })
          } catch (error) {
            failures.push({ segmentId, error: error.message })
          }
          update({ completed_count: results.length, upscale_failures: failures })
        }
        if (!results.length) throw failure(total === 1 ? failures[0].error : '全部镜头超分失败')
        return total === 1 ? results[0] : { count: results.length }
      }, { targets, targetHeight, adopt: adopt === true })
      return { job: task, chat: getAgent().trackUpscale(episode, task, chatId) }
    })
  }

  /** @param {string} episodeId @param {string} exportId */
  function requireFilmExport(episodeId, exportId) {
    const exported = store.get(exportId)
    if (!exported || exported.episode_id !== episodeId || exported.job_type !== 'VIDEO_EXPORT'
      || exported.status !== 'DONE' || !exported.result_json?.output_url) {
      throw failure('请选择当前剧集已导出的成片', 422)
    }
    return exported
  }

  /** @param {T.Job} exported */
  function filmSubtitleSource(exported) {
    const sourceId = exported.payload_json?.subtitleSourceId
    const source = sourceId ? requireFilmExport(exported.episode_id, sourceId) : exported
    const baseUrl = source.result_json.subtitle_base_url
    return baseUrl ? { ...source, result_json: { ...source.result_json, output_url: baseUrl } } : source
  }

  const filmExportJobs = /** @param {string} episodeId */ (episodeId) => store.list('job', episodeId).filter((item) => item.job_type === 'VIDEO_EXPORT')
  const completedFilmExport = /** @param {T.Job[]} exports */ (exports) => exports.findLast((item) => item.status === 'DONE' && item.result_json?.output_url)
  const hasSavedFilmSubtitles = /** @param {T.SubtitleSource} result */ (result) => ['audio', 'edited'].includes(result?.subtitle_source) && result.subtitle_url
  const filmSubtitleUrl = /** @param {T.SubtitleSource} result */ (result) => result.burned_subtitle_url || hasSavedFilmSubtitles(result) || null

  /** @param {string} episodeId @param {T.Job} [selected] */
  async function readFilmSubtitles(episodeId, selected) {
    const exported = selected || completedFilmExport(filmExportJobs(episodeId))
    if (!exported) return null
    const result = exported.result_json
    const subtitleUrl = selected ? result.subtitle_url : filmSubtitleUrl(result)
    const track = { exportId: exported.id, subtitleUrl, durationSeconds: result.duration_seconds, cues: /** @type {T.SubtitleCue[]} */ ([]), error: '' }
    if (!subtitleUrl) return track
    if (typeof subtitleUrl !== 'string') return { ...track, error: '成片字幕文件无效' }
    const file = path.basename(subtitleUrl)
    if (!file.endsWith('.srt') || subtitleUrl !== '/media/' + file) return { ...track, error: '成片字幕文件无效' }
    try {
      const text = await fsp.readFile(path.join(directory, 'media', file), 'utf8')
      return { ...track, cues: parseSubRip(text) }
    } catch (error) {
      return { ...track, error: error.code === 'ENOENT' ? '找不到成片字幕文件' : '无法读取成片字幕' }
    }
  }

  /** @param {T.SubtitleEdit} input */
  async function editFilmSubtitles({ episodeId, exportId, subtitleUrl, edits }) {
    const track = await readFilmSubtitles(episodeId)
    const exports = filmExportJobs(episodeId)
    const current = completedFilmExport(exports)
    if (!current || current.id !== exportId || track?.exportId !== exportId
      || track.subtitleUrl !== subtitleUrl || filmSubtitleUrl(current.result_json) !== subtitleUrl) {
      throw failure('成片或字幕已更新，请重新提出字幕修改', 409)
    }
    if (exports.some((item) => ['PENDING', 'RUNNING'].includes(item.status))) throw failure('正在导出成片，请稍后重试', 409)
    if (track.error) throw failure(track.error, 422)
    const source = filmSubtitleSource(current)
    const media = h3Asset(source.result_json.output_url, 'video')
    const { cues } = planSubtitleEdits(track.cues, edits, track.durationSeconds, failure)
    const { saveSubtitles, burnFilmSubtitles } = require('../film.cjs')
    return job(episodeId, 'VIDEO_EXPORT', async (_current, update) => {
      const result = {
        ...source.result_json,
        subtitle_source: 'edited',
        subtitle_cue_count: cues.length,
        subtitle_cues: cues.map((cue) => ({
          start_ms: Math.round(cue.startSeconds * 1000),
          end_ms: Math.round(cue.endSeconds * 1000),
          text: cue.text,
        })),
      }
      if (!cues.length) return { ...result, subtitle_status: 'EMPTY', subtitle_url: null, burned_subtitle_url: null }
      const subtitle = await saveSubtitles(serializeSubRip(cues), directory, store)
      const video = await burnFilmSubtitles({
        source: media.file, subtitle: subtitle.subtitle_url, duration: track.durationSeconds,
        encoder: source.result_json.encoder, directory, store, ffmpeg, onProgress: update,
      })
      return { ...result, ...subtitle, ...video, subtitle_status: 'READY' }
    }, { ...source.payload_json, subtitleSourceId: source.id })
  }

  return {
    shotVideoFile,
    videoUpscaleInput,
    saveShotTake,
    rifeRemote,
    renderShotRife,
    submitShotRife,
    submitShotPost,
    renderVideoUpscale,
    submitVideoUpscale,
    requireFilmExport,
    filmSubtitleSource,
    filmExportJobs,
    completedFilmExport,
    hasSavedFilmSubtitles,
    filmSubtitleUrl,
    readFilmSubtitles,
    editFilmSubtitles,
  }
}

module.exports = { createFilmPostJobs }
