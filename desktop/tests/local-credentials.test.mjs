import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalCredentials } from '../desktop/local-credentials.cjs'

test('local credentials ignore the legacy vault and reopen with the same private profile', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'framemark-credentials-'))
  const workspace = join(directory, 'workspace')
  const profile = join(directory, 'profile')
  const legacy = join(workspace, 'credentials.bin')
  const encrypted = join(workspace, 'credentials.local')
  const keyFile = join(profile, 'secrets', 'credentials.key')
  const keys = { apiKey: 'unit-test-text-key', videoApiKey: 'unit-test-video-key' }
  try {
    await mkdir(workspace)
    await writeFile(legacy, 'legacy encrypted data')
    const vault = createLocalCredentials(workspace, profile)
    assert.deepEqual(await vault.load(), {})
    await vault.save(keys)
    assert.deepEqual(await createLocalCredentials(workspace, profile).load(), keys)
    assert.deepEqual(await createLocalCredentials(workspace, join(directory, 'other-profile')).load(), {})
    assert.equal(await readFile(legacy, 'utf8'), 'legacy encrypted data')
    const bytes = await readFile(encrypted)
    assert.ok(!bytes.includes(keys.apiKey) && !bytes.includes(keys.videoApiKey))
    if (process.platform !== 'win32') {
      assert.equal((await stat(encrypted)).mode & 0o777, 0o600)
      assert.equal((await stat(keyFile)).mode & 0o777, 0o600)
    }
    bytes[bytes.length - 1] ^= 1
    await writeFile(encrypted, bytes)
    assert.deepEqual(await vault.load(), {})
    await vault.save(keys)
    assert.deepEqual(await vault.load(), keys)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
