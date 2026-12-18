import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { Store } = require('../desktop/store.cjs')
const { findCharacterDuplicates, mergeCharacters } = require('../desktop/character-duplicates.cjs')

const failure = (message, status = 400) => Object.assign(new Error(message), { status })

test('findCharacterDuplicates groups identical image files and merges cast references cleanly', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fm-char-dup-'))
  try {
    const mediaDir = path.join(tmpDir, 'media')
    await fsp.mkdir(mediaDir, { recursive: true })
    const pngBytes = Buffer.from('same-deepseek-character-image-bytes')
    await fsp.writeFile(path.join(mediaDir, 'a.png'), pngBytes)
    await fsp.writeFile(path.join(mediaDir, 'b.png'), pngBytes)
    await fsp.writeFile(path.join(mediaDir, 'c.png'), Buffer.from('other-character-bytes'))

    const store = new Store(path.join(tmpDir, 'story.sqlite'))
    try {
      const keepChar = store.put('character', { name: 'DeepSeek', identity_source: 'VIRTUAL', description: '主角' })
      const keepVer = store.put('character-version', { character_id: keepChar.id, version_no: 1, status: 'LOCKED', face_url: '/media/a.png' }, keepChar.id)

      const dupChar = store.put('character', { name: 'DeepSeek 副本', identity_source: 'VIRTUAL', description: '重复' })
      const dupVer = store.put('character-version', { character_id: dupChar.id, version_no: 1, status: 'DRAFT', face_url: '/media/b.png' }, dupChar.id)

      const otherChar = store.put('character', { name: '豆包', identity_source: 'VIRTUAL', description: '其他' })
      store.put('character-version', { character_id: otherChar.id, version_no: 1, status: 'LOCKED', face_url: '/media/c.png' }, otherChar.id)

      const project = store.put('project', { title: '测试短剧' })
      const cast = store.put('cast', {
        project_id: project.id,
        extracted_name: 'DeepSeek',
        character_version_id: dupVer.id,
        looks: [{ id: 'look-1', name: '常服', character_version_id: dupVer.id }],
      }, project.id)

      const { groups } = await findCharacterDuplicates(store, tmpDir)
      assert.equal(groups.length, 1)
      assert.equal(groups[0].reason, '图片完全相同')
      assert.equal(groups[0].suggestedKeepId, keepChar.id)
      assert.deepEqual(groups[0].characters.map((c) => c.id), [keepChar.id, dupChar.id])

      const merged = mergeCharacters(store, { keepId: keepChar.id, removeIds: [dupChar.id] }, failure)
      assert.deepEqual(merged, { kept: keepChar.id, removed: 1, reboundCast: 1 })
      assert.equal(store.get(dupChar.id), null)
      assert.equal(store.get(dupVer.id), null)
      const updatedCast = store.get(cast.id)
      assert.equal(updatedCast.character_version_id, keepVer.id)
      assert.equal(updatedCast.looks[0].character_version_id, keepVer.id)
      assert.ok(store.get(keepChar.id).aliases_json.includes('DeepSeek 副本'))
    } finally {
      store.close()
    }
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true })
  }
})
