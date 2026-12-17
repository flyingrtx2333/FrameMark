// @ts-check
const presets = require('./style-presets.json')

/** @param {import('./store.cjs').Store} store */
function syncStylePresets(store) {
  for (const preset of presets) {
    const id = 'preset-' + preset.key
    const current = store.get(id)
    const versionId = id + '-v1'
    if (current) {
      if (!current.is_preset || current.preset_key !== preset.key || (current.revision ?? 1) >= (preset.revision ?? 1)) continue
      // Only the bundled first version follows preset revisions.
      const version = store.get(versionId)
      if (version?.style_id !== id || version.status !== 'LOCKED' || version.prompt !== current.prompt) continue
      store.transaction(() => {
        store.put('style', { ...current, revision: preset.revision, description: preset.description, prompt: preset.prompt })
        store.put('style-version', { ...version, prompt: preset.prompt }, id)
      })
      continue
    }
    store.transaction(() => {
      store.put('style', { ...preset, id, preset_key: preset.key, preset_category: preset.category, is_preset: true })
      store.put('style-version', { id: versionId, style_id: id, version_no: 1, prompt: preset.prompt, reference_url: preset.preview_url, status: 'LOCKED' }, id)
    })
  }
}

module.exports = { syncStylePresets }
