// @ts-check
import { provide } from 'vue'
import { useStudioSession } from '@/studio/session/useStudioSession.js'
import { useShotDrafts } from '@/studio/shots/useShotDrafts.js'
import { useVideoStatus } from '@/studio/generation/useVideoStatus.js'
import { useAssetCatalog } from '@/studio/assets/useAssetCatalog.js'
import { useEpisodeJobs } from '@/studio/session/useEpisodeJobs.js'
import { useScriptEditor } from '@/studio/script/useScriptEditor.js'
import { useAssetBindings } from '@/studio/assets/useAssetBindings.js'
import { useFilmSession } from '@/studio/film/useFilmSession.js'
import { useReferenceSelection } from '@/studio/generation/useReferenceSelection.js'
import { useContinuityFramePicker } from '@/composables/studio/useContinuityFramePicker.js'
import { useContinuityFrameModal } from '@/composables/studio/useContinuityFrameModal.js'
import { useVideoInputs } from '@/studio/generation/useVideoInputs.js'
import { useShotCommands } from '@/studio/shots/useShotCommands.js'
import { useShotFrames } from '@/studio/shots/useShotFrames.js'
import { useCustomReferenceUploader } from '@/composables/studio/useCustomReferenceUploader.js'
import { useVideoReferencePicker } from '@/composables/studio/useVideoReferencePicker.js'
import { usePromptReferences } from '@/studio/generation/usePromptReferences.js'
import { useShotCast } from '@/studio/shots/useShotCast.js'
import { useFilmTimelineControls } from '@/composables/studio/useFilmTimelineControls.js'
import { useStudioRife } from '@/composables/studio/useStudioRife.js'
import { useEpisodeExportAndCover } from '@/composables/studio/useEpisodeExportAndCover.js'
import { useVideoHistoryAndEdit } from '@/composables/studio/useVideoHistoryAndEdit.js'
import { useVideoConfirmation } from '@/studio/generation/useVideoConfirmation.js'
import { useShotVideoExecution } from '@/composables/studio/useShotVideoExecution.js'
import { useFilmstripDragDrop } from '@/composables/studio/useFilmstripDragDrop.js'
import { useMediaLibraryPanel } from '@/composables/studio/useMediaLibraryPanel.js'
import { useLocalMedia } from '@/studio/session/useLocalMedia.js'
import { useEpisodeLoad } from '@/studio/session/useEpisodeLoad.js'
import { resumeEpisodeJobs } from '@/studio/session/resumeEpisodeJobs.js'
import { useAgentSync } from '@/studio/session/useAgentSync.js'
import { sessionKey, draftsKey, statusKey, catalogKey, jobsKey, scriptKey, assetsKey, filmKey, pickersKey,
  continuityKey, rolesKey, inputsKey, shotsKey, framesKey, uploadsKey, referencesKey, promptKey,
  castKey, timelineKey, rifeKey, deliveryKey, historyKey, confirmationKey, executionKey, stripKey,
  libraryKey, localKey } from '@/studio/keys.js'

export function useStudio() {
  const session = useStudioSession({ callbacks: { load: (...args) => loader.load(...args) } })
  const drafts = useShotDrafts({ session })
  const status = useVideoStatus({ session })
  const catalog = useAssetCatalog({ session, drafts })
  const jobs = useEpisodeJobs({
    session, drafts, callbacks: { pollVideo: (...args) => execution.pollVideo(...args) },
  })
  const script = useScriptEditor({ session, catalog, jobs })
  const assets = useAssetBindings({ session, drafts, status, catalog, jobs })
  const film = useFilmSession({ session, status })
  const pickers = useReferenceSelection({ session, drafts, status, catalog })
  const continuity = useContinuityFramePicker({ session, pickers })
  const roles = useContinuityFrameModal({ session, drafts, pickers, continuity })
  const inputs = useVideoInputs({ session, drafts, script, pickers, roles })
  const shots = useShotCommands({ session, drafts, catalog, jobs, script, pickers, roles, inputs })
  const frames = useShotFrames({ session, drafts, catalog, assets, pickers, inputs, shots })
  const uploads = useCustomReferenceUploader({ session, drafts, pickers, inputs, frames })
  const references = useVideoReferencePicker({ session, drafts, pickers, frames })
  const prompt = usePromptReferences({
    session, drafts, catalog, pickers, roles, inputs, references, uploads,
  })
  const cast = useShotCast({ session, drafts, catalog, assets, pickers, inputs, frames, prompt })
  const timeline = useFilmTimelineControls({ session, status, film })
  const rife = useStudioRife({
    callbacks: { refreshRifeHistory: (...args) => history.refreshRifeHistory(...args) }, session,
    status, jobs, film, timeline,
  })
  const delivery = useEpisodeExportAndCover({ session, drafts, status, jobs, film, timeline })
  const history = useVideoHistoryAndEdit({ session, drafts, status, jobs, film, pickers, rife })
  const confirmation = useVideoConfirmation({
    session, drafts, status, pickers, roles, inputs, shots,
    callbacks: {
      confirmVideoGeneration: confirmation => execution.confirmVideoGeneration(confirmation),
      videoGenerationBlockReason: shot => execution.videoGenerationBlockReason(shot),
    },
  })
  const execution = useShotVideoExecution({ session, drafts, status, catalog, pickers, inputs, delivery, confirmation })
  const strip = useFilmstripDragDrop({
    attachments: { openVideoReferencePicker: references.openVideoReferencePicker, dropCustomReferenceOnShot: uploads.dropCustomReferenceOnShot },
    session, drafts, status, jobs, pickers, inputs, frames,
  })
  const library = useMediaLibraryPanel({ session, drafts, catalog, script, pickers, frames, references, confirmation })
  const local = useLocalMedia({ session, drafts, jobs })
  const resume = resumeEpisodeJobs({ session, status, execution, delivery, jobs })
  const loader = useEpisodeLoad({ session, drafts, status, catalog, script, resume })
  useAgentSync({ session, drafts, jobs, script, pickers, shots })

  provide(sessionKey, session)
  provide(draftsKey, drafts)
  provide(statusKey, status)
  provide(catalogKey, catalog)
  provide(jobsKey, jobs)
  provide(scriptKey, script)
  provide(assetsKey, assets)
  provide(filmKey, film)
  provide(pickersKey, pickers)
  provide(continuityKey, continuity)
  provide(rolesKey, roles)
  provide(inputsKey, inputs)
  provide(shotsKey, shots)
  provide(framesKey, frames)
  provide(uploadsKey, uploads)
  provide(referencesKey, references)
  provide(promptKey, prompt)
  provide(castKey, cast)
  provide(timelineKey, timeline)
  provide(rifeKey, rife)
  provide(deliveryKey, delivery)
  provide(historyKey, history)
  provide(confirmationKey, confirmation)
  provide(executionKey, execution)
  provide(stripKey, strip)
  provide(libraryKey, library)
  provide(localKey, local)
  return { session, timeline, shots, jobs, drafts, film, status, cast, catalog }
}
