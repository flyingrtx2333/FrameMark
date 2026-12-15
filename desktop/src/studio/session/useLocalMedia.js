// @ts-check
/** @import * as T from '../../../shared/types/studio.d.ts' */
import { ref } from 'vue'
import { storyApi } from '@/api/story.js'

/** @param {Pick<T.Modules, 'session' | 'drafts' | 'jobs'>} deps */
export function useLocalMedia({ session, drafts, jobs }) {
  const { currentShot, project, notice, error, segments, wb, episode } = session
  const { refreshEpisodeInPlace } = jobs
  const { segmentSettings } = drafts

  const localVideoInput = ref(null)
  /** @param {T.InputEvent} event */
  async function importLocalVideo(event) {
    const [file] = event.target.files
    event.target.value = ''
    const target = currentShot.value
    if (!file || !target) return
    const url = URL.createObjectURL(file)
    try {
      const probe = document.createElement('video')
      /** @type {number} */
      const durationSeconds = await new Promise((resolve, reject) => {
        probe.onloadedmetadata = () => resolve(probe.duration)
        probe.onerror = () => reject(new Error('无法读取此视频，请使用 MP4 或 WebM'))
        probe.src = url
      })
      const media = await storyApi.uploadMedia(file, 'segment_video', target.project_id)
      await storyApi.importSegmentVideo(target.id, { outputUrl: media.url, durationSeconds })
      await refreshEpisodeInPlace()
      notice.value = '本机视频已导入'
    } catch (reason) {
      error.value = reason.message
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  function exportWorkbenchDialogue() {
    const text=segments.value.filter(item=>String(item.dialogue||'').trim()).map(item=>`镜头 ${wb.shotLabel(item)}\n${String(item.dialogue).trim()}`).join('\n\n')
    if(!text){notice.value='当前剧集暂无台词';return}
    const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'})),link=document.createElement('a')
    link.href=url;link.download=`${project.value.title}-${episode.value.title}-台词.txt`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  /** @param {T.Shot} segment @param {T.Cast} character */
  function useWorkbenchVoice(segment, character) {
    const voice = wb.data.voices?.[character.id]
    if (!voice?.url) { wb.openVoice(character); return }
    const settings = segmentSettings.value[segment.id]
    if (settings.modelName !== 'AutoDL-MiniMax-H3' || settings.continuityMode === 'STRICT_FIRST_FRAME') {
      error.value = '角色参考音频需使用 AutoDL H3 普通参考模式'
      return
    }
    wb.ask('采用角色参考音频', '将启用 H3 参考音频工作流。该工作流稳定性较低，确认后会把此音频与当前画面一起提交。', async () => {
      const next = JSON.parse(JSON.stringify(wb.data)); next.shotAssets ||= {}; next.shotAssets[segment.id] ||= {}
      const ids = next.shotAssets[segment.id].voiceIds || []
      next.shotAssets[segment.id].voiceIds = [...new Set([...ids, character.id])].slice(0,3)
      await wb.persist(next)
      notice.value = '角色参考音频已加入当前镜头'
    })
  }

  return {
    useWorkbenchVoice, localVideoInput, exportWorkbenchDialogue, importLocalVideo,
  }
}
