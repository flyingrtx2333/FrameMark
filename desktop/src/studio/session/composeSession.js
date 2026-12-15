// @ts-check
/** @import * as T from '@/studio/ports' */
import { provide } from 'vue'
import { useStudioSession } from '@/studio/session/useStudioSession.js'
import { useShotDrafts } from '@/studio/shots/useShotDrafts.js'
import { useVideoStatus } from '@/studio/generation/useVideoStatus.js'
import { useAssetCatalog } from '@/studio/assets/useAssetCatalog.js'
import { useEpisodeJobs } from '@/studio/session/useEpisodeJobs.js'
import { useScriptEditor } from '@/studio/script/useScriptEditor.js'
import { useAssetBindings } from '@/studio/assets/useAssetBindings.js'
import { sessionKey, draftsKey, statusKey, catalogKey, jobsKey, scriptKey, assetsKey } from '@/studio/keys.js'

/** @param {{callbacks:{load:T.Ports['session']['load'], pollVideo:T.Modules['execution']['pollVideo']}}} deps */
export function composeSession({ callbacks }) {
  const session = useStudioSession({ callbacks: {
    load: callbacks.load,
    refreshCast: (...args) => jobs.refreshCast(...args),
    applyChanges: patch => jobs.applyChanges(patch),
    invalidateScenes: () => catalog.invalidateScenes(),
  } })
  const drafts = useShotDrafts({ session })
  const status = useVideoStatus({ session })
  const catalog = useAssetCatalog({ session, drafts })
  const jobs = useEpisodeJobs({
    session, drafts, callbacks: { pollVideo: callbacks.pollVideo },
  })
  const script = useScriptEditor({ session, catalog, jobs })
  const assets = useAssetBindings({ session, drafts, status, catalog, jobs })

  provide(sessionKey, session)
  provide(draftsKey, drafts)
  provide(statusKey, status)
  provide(catalogKey, catalog)
  provide(jobsKey, jobs)
  provide(scriptKey, script)
  provide(assetsKey, assets)
  return { session, drafts, status, catalog, jobs, script, assets }
}
