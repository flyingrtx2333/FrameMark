// @ts-check
/** @import * as T from '@/studio/ports' */
import { provide } from 'vue'
import { useFilmSession } from '@/studio/film/useFilmSession.js'
import { useFilmTimelineControls } from '@/composables/studio/useFilmTimelineControls.js'
import { useStudioRife } from '@/composables/studio/useStudioRife.js'
import { useEpisodeExportAndCover } from '@/composables/studio/useEpisodeExportAndCover.js'
import { useVideoHistoryAndEdit } from '@/composables/studio/useVideoHistoryAndEdit.js'
import { filmKey, timelineKey, rifeKey, deliveryKey, historyKey } from '@/studio/keys.js'

/** @param {Pick<T.Modules, 'session' | 'drafts' | 'status' | 'jobs' | 'pickers'>} deps */
export function composeFilm({ session, drafts, status, jobs, pickers }) {
  const film = useFilmSession({ session, status })
  const timeline = useFilmTimelineControls({ session, status, film })
  const rife = useStudioRife({
    callbacks: { refreshRifeHistory: (...args) => history.refreshRifeHistory(...args) }, session,
    status, jobs, film, timeline,
  })
  const delivery = useEpisodeExportAndCover({ session, drafts, status, jobs, film, timeline })
  const history = useVideoHistoryAndEdit({ session, drafts, status, jobs, film, pickers, rife })

  provide(filmKey, film)
  provide(timelineKey, timeline)
  provide(rifeKey, rife)
  provide(deliveryKey, delivery)
  provide(historyKey, history)
  return { film, timeline, delivery }
}
