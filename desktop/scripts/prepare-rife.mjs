import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { inflateRawSync } from 'node:zlib'

const release = '20221029'
const repo = 'nihui/rife-ncnn-vulkan'
const raw = `https://raw.githubusercontent.com/${repo}/${release}`
const exec = promisify(execFile)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

// Only fetch the pinned executable entries from the 400+ MB multi-model archive.
// Verify the unpacked bytes before installing anything into the application.
async function install(root, file, hash, url, range) {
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
    if (digest(bytes) !== hash) throw Error('RIFE checksum mismatch: '+file)
    if (range) await fs.writeFile(temp,bytes)
    await fs.rename(temp,target)
  } finally {
    await fs.rm(temp,{force:true})
  }
}

export async function prepareRife(directory, platform) {
  const root = path.join(directory,'rife')
  const archive = `https://github.com/${repo}/releases/download/${release}/rife-ncnn-vulkan-${release}-`
  if (platform === 'darwin') {
    await install(root,'rife-ncnn-vulkan','d11429c72f0cddfb170fd131ee9373dc5329a5729c4382c0acfd40092e5ed19a',archive+'macos.zip',[90,8288218])
    await fs.chmod(path.join(root,'rife-ncnn-vulkan'),0o755)
  }
  // The Windows SSH worker uses the same pinned engine and weights as the desktop app.
  const win = platform === 'darwin' ? path.join(root,'windows') : root
  await install(win,'rife-ncnn-vulkan.exe','4b970319db2814c82b15fceed8193151560a676a9eb63f20d4877be77b98f44f',archive+'windows.zip',[131127431,133329345])
  await install(win,'vcomp140.dll','54fe6b087528b33c2969143d811eb62f1bd49071d37de9db0745fc079764d698',archive+'windows.zip',[431439064,431530179])
  const model = 'rife-v4.6/flownet'
  await install(root,model+'.bin','f334ed2260149ce0188a6dcf049844e8b0cdd912e01cbcfb63553157d2508958',raw+'/models/'+model+'.bin')
  await install(root,model+'.param','724569596bcd1e7b9fa50455c604777ebed99746d2ef40aa86e31b5725f1053c',raw+'/models/'+model+'.param')
  await install(root,'LICENSE-rife','a73beab18143600af0b10c6050a953ec233775ce31c2bf3373a794db535329fd',raw+'/LICENSE')
}

if (process.argv[1] === fileURLToPath(import.meta.url) && ['win32','darwin'].includes(process.platform)) {
  const target = process.platform === 'darwin' ? 'mac' : 'win'
  await prepareRife(fileURLToPath(new URL(`../.vendor/${target}/${process.arch}`,import.meta.url)), process.platform)
}
