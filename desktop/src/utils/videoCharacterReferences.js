import { characterReferenceUrl } from '../../desktop/character-reference.mjs'

export function usesArkCharacterAssets(modelName) {
  return String(modelName || '').startsWith('doubao-seedance-')
}

export function characterImageReferenceCount(character) {
  const urls = [...new Set((character?.project_reference_urls || []).map(item => item?.url).filter(Boolean))]
  return urls.length || (characterReferenceUrl(character) ? 1 : 0)
}
