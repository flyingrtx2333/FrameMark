export function characterReferenceUrl(character) {
  // The character editor stores the original sheet in face_url and a derived portrait in full_body_url.
  return character?.face_url || character?.contact_sheet_url || character?.full_body_url || character?.half_body_url || ''
}

// A take can use a different costume from the project default. Compare the
// actual single-person inputs where possible, including their small details.
export function characterLookOptions(person) {
  const distinct = new Map()
  for (const look of person.looks || []) {
    const url = look.full_body_url || characterReferenceUrl(look)
    if (url && !distinct.has(url)) distinct.set(url,{url,lookId:look.id,name:look.name,description:look.description})
  }
  const url = person.video_identity_url || person.full_body_url || characterReferenceUrl(person)
  if (url && !distinct.has(url)) distinct.set(url,{url,lookId:null,name:'当前定装',description:person.description})
  return [...distinct.values()]
}
