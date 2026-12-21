// @ts-check
/** @import { CastInput, CastMemberRecord } from '../shared/types/domain' */
const { characterReferenceUrl } = require('./character-reference.mjs')

/** @param {string} value */
const key = value => typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : ''

/**
 * Resolve only the library requests identified by the writer. A project role
 * can have a different name from its library entry.
 * @param {InstanceType<typeof import('./store.cjs').Store>} store
 * @param {string} projectId
 * @param {CastInput[]} characters
 * @param {{id: string, name: string}[]} selected
 */
function resolveCastReferences(store, projectId, characters, selected) {
  const requested = characters.filter(person => person.referenceName && !person.referenceVersionId)
  if (!requested.length) return
  const used = new Set(characters.map(person => person.referenceVersionId).filter(Boolean))
  const library = new Map(store.list('character').map(item => [item.id, item]))
  const latest = new Map()
  const available = new Set()
  for (const version of store.list('character-version')) {
    if (version.status !== 'LOCKED' || !library.has(version.character_id) || !characterReferenceUrl(version)) continue
    available.add(version.id)
    const current = latest.get(version.character_id)
    if (!current || version.version_no > current.version_no) latest.set(version.character_id, version)
  }
  /** @type {CastMemberRecord[]} */
  const history = store.list('cast').filter(item => item.project_id !== projectId && available.has(item.character_version_id))

  for (const person of requested) {
    const name = key(person.referenceName)
    const source = key(person.referenceProject)
    const manual = selected.filter(version => key(version.name) === name)
    if (manual.length > 1) continue
    // Store.list returns most recently updated bindings first. Keep the actual
    // adopted version, even when the library has since gained a new version.
    const previous = history.find(item => {
      if (![item.extracted_name, ...(item.aliases || [])].some(alias => key(alias) === name)) return false
      return !source || key(store.get(item.project_id, 'project')?.title) === source
    })
    let id = manual.length === 1 ? manual[0].id : previous?.character_version_id
    if (!id && !source) {
      const matches = [...library.values()].filter(item => latest.has(item.id)
        && [item.name, ...(item.aliases || [])].some(alias => key(alias) === name))
      if (matches.length === 1) id = latest.get(matches[0].id).id
    }
    if (id && !used.has(id)) {
      person.referenceVersionId = id
      used.add(id)
    }
  }
}

/** @param {CastMemberRecord} person @param {string} [outfit] */
function needsPortrait(person, outfit) {
  return person.role_type !== 'EXTRA' && Boolean(outfit || (!person.reference_name && !characterReferenceUrl(person)))
}

/** @param {CastMemberRecord} person @param {import('./services/types').Portrait} candidate */
function isCurrentPortraitCandidate(person, candidate) {
  return person.id === candidate.id && person.extracted_name === candidate.name
    && (person.character_version_id || null) === candidate.versionId && needsPortrait(person, candidate.instruction)
}

/** @param {CastMemberRecord} cast @param {string} [lookId] @returns {CastMemberRecord} */
function shotCast(cast, lookId) {
  const look = lookId && cast.looks?.find(item => item.id === lookId)
  if (!look) return cast
  const details = { look_name: look.name, description: look.description || cast.description }
  // A costume note alone does not replace the approved sheet. Keep explicit bindings isolated.
  if (!look.character_version_id && !look.face_media_id && !characterReferenceUrl(look)) {
    return { ...cast, ...details }
  }
  return {
    ...cast, ...details,
    character_version_id: look.character_version_id || null, face_media_id: look.face_media_id || null,
    face_url: look.face_url, full_body_url: look.full_body_url, half_body_url: look.half_body_url,
    contact_sheet_url: look.contact_sheet_url, ark_asset_id: null, ark_asset_ids: [],
  }
}

module.exports = { resolveCastReferences, needsPortrait, isCurrentPortraitCandidate, shotCast }
