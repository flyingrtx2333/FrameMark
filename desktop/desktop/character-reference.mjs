export function characterReferenceUrl(character) {
  // The character editor stores the original sheet in face_url and a derived portrait in full_body_url.
  return character?.face_url || character?.contact_sheet_url || character?.full_body_url || character?.half_body_url || ''
}
