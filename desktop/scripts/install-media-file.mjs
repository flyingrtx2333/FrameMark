import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { inflateRawSync } from 'node:zlib'


const exec = promisify(execFile)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

// Only fetch the pinned executable entries from the 400+ MB multi-model archive.
// Verify the unpacked bytes before installing anything into the application.
export async function install(root, file, hash, url, range) {
  const target = path.join(root,file)
  await fs.mkdir(path.dirname(target),{recursive:true})
  if (await fs.readFile(target).then(bytes => digest(bytes) === hash, () => false)) return
  const temp = target + '.' + randomUUID()
  try {
    const {stdout} = await exec(process.platform === 'win32' ? 'curl.exe' : 'curl',
      ['-fsSL','--retry','2','--max-time','240','-o',temp,'-w','%{http_code}',...(range ? ['-r',range.join('-')] : []),url])
    let bytes = await fs.readFile(temp)
    if (range) {
      if (stdout === '200') bytes = bytes.subarray(range[0],range[1]+1)
      if (bytes.readUInt32LE(0) !== 0x04034b50 || bytes.readUInt16LE(8) !== 8) throw Error('Invalid RIFE archive')
      const start = 30 + bytes.readUInt16LE(26) + bytes.readUInt16LE(28)
      bytes = inflateRawSync(bytes.subarray(start,start+bytes.readUInt32LE(18)),{maxOutputLength:32*1024*1024})
    }
    if (digest(bytes) !== hash) throw Error('Media checksum mismatch: '+file)
    if (range) await fs.writeFile(temp,bytes)
    await fs.rename(temp,target)
  } finally {
    await fs.rm(temp,{force:true})
  }
}
