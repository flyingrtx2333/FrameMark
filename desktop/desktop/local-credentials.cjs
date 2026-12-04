const fs = require('node:fs/promises')
const path = require('node:path')
const { createCipheriv, createDecipheriv, randomBytes, randomUUID } = require('node:crypto')

const algorithm = 'aes-256-gcm'
const version = Buffer.from('FM1')
const nonceLength = 12
const tagLength = 16
const headerLength = version.length + nonceLength + tagLength

async function readIfPresent(filename) {
  try {
    return await fs.readFile(filename)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

async function writePrivateFile(filename, bytes, install) {
  const temporary = filename + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' })
    await install(temporary, filename)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

function createLocalCredentials(workspace, profile) {
  const filename = path.join(workspace, 'credentials.local')
  const keyDirectory = path.join(profile, 'secrets')
  const keyFile = path.join(keyDirectory, 'credentials.key')

  async function encryptionKey() {
    const existing = await readIfPresent(keyFile)
    if (existing) return existing
    const key = randomBytes(32)
    await fs.mkdir(keyDirectory, { recursive: true, mode: 0o700 })
    try {
      await writePrivateFile(keyFile, key, fs.link)
      return key
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      return fs.readFile(keyFile)
    }
  }

  return {
    async save(value) {
      const nonce = randomBytes(nonceLength)
      const cipher = createCipheriv(algorithm, await encryptionKey(), nonce)
      const payload = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
      await writePrivateFile(filename, Buffer.concat([version, nonce, cipher.getAuthTag(), payload]), fs.rename)
    },
    async load() {
      const bytes = await readIfPresent(filename)
      if (!bytes || bytes.length <= headerLength || !bytes.subarray(0, version.length).equals(version)) return {}
      const key = await readIfPresent(keyFile)
      if (!key) return {}
      const tagStart = version.length + nonceLength
      try {
        const decipher = createDecipheriv(algorithm, key, bytes.subarray(version.length, tagStart))
        decipher.setAuthTag(bytes.subarray(tagStart, headerLength))
        const clear = Buffer.concat([decipher.update(bytes.subarray(headerLength)), decipher.final()])
        return JSON.parse(clear.toString('utf8'))
      } catch {
        return {}
      }
    },
  }
}

module.exports = { createLocalCredentials }
