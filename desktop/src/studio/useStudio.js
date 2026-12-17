// @ts-check
import { provide } from 'vue'
import { composeSession } from '@/studio/session/composeSession.js'
import { composeShots } from '@/studio/shots/composeShots.js'
import { composeFilm } from '@/studio/film/composeFilm.js'
import { useVideoConfirmation } from '@/studio/generation/useVideoConfirmation.js'
import { useShotVideoExecution } from '@/composables/studio/useShotVideoExecution.js'
import { useMediaLibraryPanel } from '@/composables/studio/useMediaLibraryPanel.js'
import { useLocalMedia } from '@/studio/session/useLocalMedia.js'
import { useEpisodeLoad } from '@/studio/session/useEpisodeLoad.js'
import { resumeEpisodeJobs } from '@/studio/session/resumeEpisodeJobs.js'
import { useAgentSync } from '@/studio/session/useAgentSync.js'
import { confirmationKey, executionKey, libraryKey, localKey } from '@/studio/keys.js'

export function useStudio() {
  const { session, drafts, status, catalog, jobs, script, assets } = composeSession({
    callbacks: { load: (...args) => loader.load(...args), pollVideo: (...args) => execution.pollVideo(...args) },
  })
  const { pickers, roles, inputs, shots, frames, references, cast } = composeShots({
    session, drafts, status, catalog, jobs, script, assets,
  })
  const { film, timeline, delivery } = composeFilm({ session, drafts, status, jobs, pickers })
  const confirmation = useVideoConfirmation({
    session, drafts, status, pickers, roles, inputs, shots,
    callbacks: {
      confirmVideoGeneration: confirmation => execution.confirmVideoGeneration(confirmation),
      videoGenerationBlockReason: shot => execution.videoGenerationBlockReason(shot),
    },
  })
  const execution = useShotVideoExecution({ session, drafts, status, catalog, pickers, inputs, delivery, confirmation })
  const library = useMediaLibraryPanel({ session, drafts, catalog, script, pickers, frames, references, confirmation })
  const local = useLocalMedia({ session, drafts, jobs })
  const resume = resumeEpisodeJobs({ session, status, execution, delivery, jobs })
  const loader = useEpisodeLoad({ session, drafts, status, catalog, script, resume })
  useAgentSync({ session, drafts, jobs, script, pickers, shots, film })

  provide(confirmationKey, confirmation)
  provide(executionKey, execution)
  provide(libraryKey, library)
  provide(localKey, local)
  return { session, timeline, shots, jobs, drafts, film, status, cast, catalog }
}
