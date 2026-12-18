// @ts-check
const { createHash } = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')

/** @param {string} directory @param {string} url @param {Map<string, Promise<string>>} cache @returns {Promise<string>} */
function imageSignature(directory, url, cache) {
  if (!url) return Promise.resolve('')
  if (!url.startsWith('/media/')) return Promise.resolve(`url:${url}`)
  const filePath = path.join(directory, 'media', path.basename(url))
  const existing = cache.get(filePath)
  if (existing) return existing
  const task = fsp.readFile(filePath)
    .then((bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`)
    .catch(() => `url:${url}`)
  cache.set(filePath, task)
  return task
}

/** @param {any} a @param {any} b */
function compareKeepPriority(a, b) {
  const lockedDiff = Number(b.locked) - Number(a.locked)
  if (lockedDiff) return lockedDiff
  const refDiff = b.projectCount - a.projectCount
  if (refDiff) return refDiff
  const imageDiff = Number(Boolean(b.face_url)) - Number(Boolean(a.face_url))
  if (imageDiff) return imageDiff
  return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''))
}

/** @param {InstanceType<typeof import('./store.cjs').Store>} store @param {string} directory */
async function findCharacterDuplicates(store, directory) {
  const characters = store.list('character')
  if (characters.length < 2) return { groups: [] }

  /** @type {Map<string, any[]>} */
  const versionsByChar = new Map()
  /** @type {Map<string, string>} */
  const versionToChar = new Map()
  for (const char of characters) {
    const versions = store.list('character-version', char.id)
    versionsByChar.set(char.id, versions)
    for (const v of versions) versionToChar.set(v.id, char.id)
  }

  /** @type {Map<string, Set<string>>} */
  const projectSets = new Map()
  for (const link of store.list('cast')) {
    const charId = versionToChar.get(link.character_version_id)
    if (!charId || !link.project_id) continue
    if (!projectSets.has(charId)) projectSets.set(charId, new Set())
    projectSets.get(charId)?.add(link.project_id)
  }

  /** @type {Map<string, Promise<string>>} */
  const shaCache = new Map()
  const entries = await Promise.all(characters.map(async (char) => {
    const versions = versionsByChar.get(char.id) || []
    const primary = versions.find((/** @type {any} */ v) => v.status === 'LOCKED') || versions[0] || null
    const faceUrl = primary?.face_url || primary?.full_body_url || ''
    const signature = await imageSignature(directory, faceUrl, shaCache)
    return {
      id: char.id,
      name: char.name,
      identity_source: char.identity_source,
      face_url: faceUrl,
      version_no: primary?.version_no || 1,
      locked: primary?.status === 'LOCKED',
      projectCount: projectSets.get(char.id)?.size || 0,
      updated_at: char.updated_at,
      created_at: char.created_at,
      signature,
      nameKey: String(char.name || '').trim().toLowerCase(),
    }
  }))

  const parent = entries.map((_, i) => i)
  /** @param {number} i @returns {number} */
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  /** @param {number} a @param {number} b */
  const union = (a, b) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }

  const byImage = new Map()
  const byName = new Map()
  const imageMatchSet = new Set()
  const nameMatchSet = new Set()

  entries.forEach((entry, index) => {
    if (entry.signature) {
      if (byImage.has(entry.signature)) {
        const first = byImage.get(entry.signature)
        union(first, index)
        imageMatchSet.add(first)
        imageMatchSet.add(index)
      } else {
        byImage.set(entry.signature, index)
      }
    }
    if (entry.nameKey) {
      const scopedName = `${entry.identity_source}:${entry.nameKey}`
      if (byName.has(scopedName)) {
        const first = byName.get(scopedName)
        union(first, index)
        nameMatchSet.add(first)
        nameMatchSet.add(index)
      } else {
        byName.set(scopedName, index)
      }
    }
  })

  /** @type {Map<number, Array<{ entry: (typeof entries)[number], index: number }>>} */
  const buckets = new Map()
  entries.forEach((entry, index) => {
    const root = find(index)
    const bucket = buckets.get(root) || []
    bucket.push({ entry, index })
    buckets.set(root, bucket)
  })

  const groups = []
  for (const members of buckets.values()) {
    if (members.length < 2) continue
    const sorted = members.map((m) => m.entry).sort(compareKeepPriority)
    const allSameImage = sorted.every((c) => c.signature && c.signature === sorted[0].signature)
    const allSameName = sorted.every((c) => c.nameKey && c.nameKey === sorted[0].nameKey)
    const hasImageMatch = members.some((m) => imageMatchSet.has(m.index))
    const reason = allSameImage && allSameName
      ? '同名且同图'
      : allSameImage
        ? '图片完全相同'
        : allSameName
          ? '角色同名'
          : (hasImageMatch ? '同图或同名关联' : '角色同名')
    groups.push({
      id: sorted[0].id,
      reason,
      suggestedKeepId: sorted[0].id,
      characters: sorted.map(({ signature: _s, nameKey: _n, ...rest }) => rest),
    })
  }
  return { groups }
}

/** @param {InstanceType<typeof import('./store.cjs').Store>} store @param {Record<string, any>} data @param {(msg: string, status?: number) => Error} failure */
function mergeCharacters(store, data, failure) {
  const keepId = String(data?.keepId || '').trim()
  const removeIds = [...new Set((Array.isArray(data?.removeIds) ? data.removeIds : []).map((id) => String(id || '').trim()).filter(Boolean))]
  if (!keepId || !removeIds.length || removeIds.includes(keepId)) throw failure('请选择要保留和合并的角色', 422)

  return store.transaction(() => {
    const keep = store.get(keepId, 'character')
    if (!keep) throw failure('保留的目标角色不存在', 404)
    const keepVersions = store.list('character-version', keepId)
    const keepVersionId = keepVersions.find((v) => v.status === 'LOCKED')?.id || keepVersions[0]?.id || null

    const removeSet = new Set()
    const removeVersionIds = new Set()
    const aliases = new Set(Array.isArray(keep.aliases_json) ? keep.aliases_json : [])
    let stageModelSha = keep.stage_model_sha || ''
    let stagePosterId = keep.stage_poster_id || ''

    for (const id of removeIds) {
      const target = store.get(id, 'character')
      if (!target) throw failure('待合并的角色已不存在，请刷新', 409)
      removeSet.add(id)
      if (target.name && target.name !== keep.name) aliases.add(target.name)
      for (const alias of Array.isArray(target.aliases_json) ? target.aliases_json : []) {
        if (alias && alias !== keep.name) aliases.add(alias)
      }
      if (!stageModelSha && target.stage_model_sha) {
        stageModelSha = target.stage_model_sha
        stagePosterId = target.stage_poster_id || ''
      }
      for (const version of store.list('character-version', id)) removeVersionIds.add(version.id)
    }

    let reboundCast = 0
    if (keepVersionId && removeVersionIds.size) {
      for (const cast of store.list('cast')) {
        const directMatch = removeVersionIds.has(cast.character_version_id)
        const looksList = Array.isArray(cast.looks) ? cast.looks : null
        const lookMatch = Boolean(looksList && looksList.some((/** @type {any} */ look) => removeVersionIds.has(look.character_version_id)))
        if (!directMatch && !lookMatch) continue
        const nextLooks = looksList
          ? looksList.map((/** @type {any} */ look) => (removeVersionIds.has(look.character_version_id) ? { ...look, character_version_id: keepVersionId } : look))
          : cast.looks
        store.put('cast', {
          ...cast,
          ...(directMatch ? { character_version_id: keepVersionId } : {}),
          ...(nextLooks ? { looks: nextLooks } : {}),
        }, cast.project_id)
        reboundCast += 1
      }
    }

    store.put('character', {
      ...keep,
      aliases_json: [...aliases],
      ...(stageModelSha && !keep.stage_model_sha ? { stage_model_sha: stageModelSha, stage_poster_id: stagePosterId } : {}),
    })

    for (const versionId of removeVersionIds) store.delete(versionId)
    for (const id of removeSet) store.delete(id)

    return { kept: keepId, removed: removeSet.size, reboundCast }
  })
}

module.exports = { findCharacterDuplicates, mergeCharacters }
