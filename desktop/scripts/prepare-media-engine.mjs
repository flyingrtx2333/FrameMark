import {prepareRife} from './prepare-rife.mjs'
import './prepare-speech.mjs'
import fs from 'node:fs/promises'
import {createWriteStream} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createRequire} from 'node:module'
import {createGunzip} from 'node:zlib'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
const root=fileURLToPath(new URL('..',import.meta.url)),require=createRequire(import.meta.url)
const target=process.argv[2]||'mac',arch=process.argv[3]||(target==='mac'?(process.platform==='darwin'?process.arch:'arm64'):'x64')
if(!['mac','win'].includes(target)||!['arm64','x64'].includes(arch))throw Error('Unsupported packaging target')
const platform=target==='mac'?'darwin':'win32',directory=path.join(root,'.vendor',target,arch),name=target==='win'?'ffmpeg.exe':'ffmpeg'
await fs.mkdir(directory,{recursive:true})
const output=path.join(directory,name),pkg=require('ffmpeg-static/package.json'),tag=pkg['ffmpeg-static']['binary-release-tag'],base='https://github.com/eugeneware/ffmpeg-static/releases/download/'+tag
if(platform===process.platform&&arch===process.arch){await fs.copyFile(require('ffmpeg-static'),output)}
else {
  try{await fs.stat(output)}catch{
    const response=await fetch(`${base}/ffmpeg-${platform}-${arch}.gz`,{signal:AbortSignal.timeout(180000)})
    if(!response.ok)throw Error('Unable to download target FFmpeg engine: '+response.status)
    const temporary=output+'.partial'
    try{await pipeline(Readable.fromWeb(response.body),createGunzip(),createWriteStream(temporary));await fs.rename(temporary,output)}catch(error){await fs.rm(temporary,{force:true});throw error}
  }
}
await fs.chmod(output,0o755)
for(const suffix of ['README','LICENSE']){
  if(platform===process.platform&&arch===process.arch)await fs.copyFile(require('ffmpeg-static')+'.'+suffix,path.join(directory,'ffmpeg.'+suffix))
  else{const response=await fetch(`${base}/${platform}-${arch}.${suffix}`);if(!response.ok)throw Error('Missing media engine license');await fs.writeFile(path.join(directory,'ffmpeg.'+suffix),await response.text())}
}
await fs.writeFile(path.join(directory,'ffmpeg-source.txt'),`Unmodified standalone FFmpeg binary supplied by ffmpeg-static ${pkg.version}, release ${tag}.\nBinary, build recipes and corresponding source information: https://github.com/eugeneware/ffmpeg-static/releases/tag/${tag}\nFFmpeg source: https://ffmpeg.org/download.html\n`)
await prepareRife(directory,platform)
console.log(`Prepared ${target}/${arch} media engine`)
