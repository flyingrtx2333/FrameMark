// @ts-check
/** @import * as T from '@/studio/ports' */
import { provide } from 'vue'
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
import { useFilmstripDragDrop } from '@/composables/studio/useFilmstripDragDrop.js'
import { pickersKey, continuityKey, rolesKey, inputsKey, shotsKey, framesKey, uploadsKey, referencesKey, promptKey, castKey, stripKey } from '@/studio/keys.js'

/** @param {Pick<T.Modules, 'session' | 'drafts' | 'status' | 'catalog' | 'jobs' | 'script' | 'assets'>} deps */
export function composeShots({ session, drafts, status, catalog, jobs, script, assets }) {
  const pickers = useReferenceSelection({ session, drafts, status, catalog })
  const continuity = useContinuityFramePicker({ session, pickers })
  const roles = useContinuityFrameModal({ session, drafts, pickers, continuity })
  const inputs = useVideoInputs({ session, drafts, script, pickers, roles })
  const shots = useShotCommands({ session, drafts, catalog, jobs, script, pickers, roles, inputs })
  const frames = useShotFrames({ session, drafts, catalog, assets, pickers, inputs, shots })
  const uploads = useCustomReferenceUploader({ session, drafts, pickers, inputs, frames })
  const references = useVideoReferencePicker({ session, drafts, pickers, frames, status })
  const prompt = usePromptReferences({
    session, drafts, catalog, pickers, roles, inputs, references, uploads,
  })
  const cast = useShotCast({ session, drafts, catalog, assets, pickers, inputs, frames, prompt })
  const strip = useFilmstripDragDrop({
    attachments: { openVideoReferencePicker: references.openVideoReferencePicker, dropCustomReferenceOnShot: uploads.dropCustomReferenceOnShot },
    session, drafts, status, jobs, pickers, inputs, frames,
  })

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
  provide(stripKey, strip)
  return { pickers, roles, inputs, shots, frames, references, cast }
}
