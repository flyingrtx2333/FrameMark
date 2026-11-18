export function usesArkCharacterAssets(modelName) {
  return String(modelName || '').startsWith('doubao-seedance-')
}

export function characterImageReferenceCount(character) {
  const urls = [...new Set((character?.project_reference_urls || []).map(item => item?.url).filter(Boolean))]
  return urls.length || (character?.face_url ? 1 : 0)
}
