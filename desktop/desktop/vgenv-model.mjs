export const vgenvModelName = 'vgenv-base'
export const defaultVgenvTier = 'fast'
export const vgenvTiers = [
  { value: 'swift', label: '极速' },
  { value: 'fast', label: '快速', supportsUpscale: true },
  { value: 'standard', label: '标准', supportsUpscale: true },
  { value: 'enhanced', label: '增强' },
  { value: 'quality', label: '高质量', supportsUpscale: true },
]

// Keep the requested output on the shot. Only the vgenv wire format separates
// the generation resolution and the optional 2x pass.
const upscaleSources = new Map([['1k', '480p'], ['2k', '768p']])
export const vgenvUpscaleSource = resolution => upscaleSources.get(resolution)
// V4 defaults to deoil on Fast and Standard, even for combinations that reject it.
export function vgenvDeoilAvailable(tier, resolution, combatEnhancement) {
  return (tier === 'fast' || tier === 'standard') && !vgenvUpscaleSource(resolution) && !combatEnhancement
}

export function vgenvResolutions(tier = defaultVgenvTier) {
  const native = [...upscaleSources.values()]
  return vgenvTiers.find(item => item.value === tier)?.supportsUpscale
    ? [...native, ...upscaleSources.keys()] : native
}

export function vgenvTierForModel(name) {
  if (name === vgenvModelName) return defaultVgenvTier
  return vgenvTiers.find(({ value }) => name === `${vgenvModelName}-${value}`)?.value
}

export function normalizeVideoModelName(name) {
  return vgenvTierForModel(name) ? vgenvModelName : name
}
