export const vgenvModelName = 'vgenv-base'
export const defaultVgenvTier = 'fast'
export const vgenvTiers = [
  { value: 'swift', label: '极速' },
  { value: 'fast', label: '快速' },
  { value: 'standard', label: '标准' },
  { value: 'enhanced', label: '增强' },
  { value: 'quality', label: '高质量' },
]

export function vgenvTierForModel(name) {
  if (name === vgenvModelName) return defaultVgenvTier
  return vgenvTiers.find(({ value }) => name === `${vgenvModelName}-${value}`)?.value
}

export function normalizeVideoModelName(name) {
  return vgenvTierForModel(name) ? vgenvModelName : name
}
