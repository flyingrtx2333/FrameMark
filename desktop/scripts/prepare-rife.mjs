import { install } from './install-media-file.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const release = '20221029'
const repo = 'nihui/rife-ncnn-vulkan'
const raw = `https://raw.githubusercontent.com/${repo}/${release}`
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
