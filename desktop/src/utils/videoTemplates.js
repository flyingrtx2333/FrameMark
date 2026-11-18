export function templateInputs(template, replacements = {}) {
  const allowed = new Set(template.slots.filter(slot => slot.replaceable).map(slot => slot.key))
  const selected = Object.fromEntries(Object.entries(replacements).filter(([key, value]) => allowed.has(key) && value))
  return { version: template.version, replacements: selected }
}

export function templateDraft(template) {
  return template ? {
    id: template.id, version: template.version, name: template.name, description: template.description,
    coverAssetId: 'existing', coverUrl: template.cover_url,
    exampleAssetId: template.example_url ? 'existing' : null, exampleUrl: template.example_url,
    config: { ...template.config },
    slots: template.editor_slots.map(slot => ({ assetId: slot.asset_id, label: slot.label, replaceable: slot.replaceable,
      url: slot.reference.url, mediaType: slot.reference.media_type })),
  } : { id: '', name: '', description: '', coverAssetId: '', coverUrl: '', exampleAssetId: null, exampleUrl: '', slots: [],
    config: { prompt: '', modelName: '', resolution: '768p', aspectRatio: '9:16', durationSeconds: 5, generateAudio: false } }
}

export function templateSavePayload(draft) {
  return { name: draft.name, description: draft.description, coverAssetId: draft.coverAssetId,
    exampleAssetId: draft.exampleAssetId, ...(draft.version ? { version: draft.version } : {}), config: { ...draft.config },
    slots: draft.slots.map(({ assetId, label, replaceable }) => ({ assetId, label, replaceable })) }
}
