/** @param {import('../../shared/types/api').LibraryItem[]} styles */
export function lockedStyleVersions(styles) {
  return styles.flatMap((style) => (style.versions || [])
    .filter((version) => version.status === 'LOCKED')
    .map((version) => ({
      ...version,
      style_id: style.id,
      styleName: style.name,
      styleDescription: style.description || '',
      reference_url: version.reference_url || style.preview_url,
      preset_key: version.preset_key || style.preset_key,
      category: style.preset_category || '',
      family: style.family,
      isPreset: Boolean(style.is_preset),
    })))
}
