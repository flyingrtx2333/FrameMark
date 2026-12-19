const fs=require('node:fs/promises')
const {spawn}=require('node:child_process')
const {feedFrames}=require('./film-adjustment-render.cjs')
const children=new Set()

function run(executable,args,onTime,cwd,frames,onLog) {
  return new Promise((resolve,reject)=>{
    const child=spawn(executable,args,{cwd,windowsHide:true,stdio:frames?.layer?['pipe','pipe','pipe','pipe']:'pipe'})
    children.add(child)
    if(frames)feedFrames(child,frames)
    let tail=''
    child.stderr.on('data',chunk=>{
      const text=chunk.toString('utf8')
      tail=(tail+text).slice(-8000)
      onLog?.(text)
      if(onTime){
        const matches=[...text.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)]
        const last=matches.at(-1)
        if(last)onTime(Number(last[1])*3600+Number(last[2])*60+Number(last[3]))
      }
    })
    child.once('error',()=>{children.delete(child);reject(new Error('本地视频引擎无法启动，请重新安装桌面版'))})
    child.once('close',code=>{
      children.delete(child)
      if (code===0) return resolve()
      const error=new Error(onLog?'RIFE 补帧失败，请检查显卡驱动与可用显存':'本地视频导出失败；原素材与剪辑草稿未修改')
      if (code!==null && /h264_(videotoolbox|nvenc|qsv|amf)/.test(tail) &&
          /open.*encoder|initializ.*encoder|cannot create|compression session|encode failed|error submitting|device failed/i.test(tail))
        error.hardwareFailure=true
      reject(error)
    })
  })
}
function streamEncoding(videoLine, audioLine) {
  const codec = videoLine.split('Video: ')[1]?.split(' ')[0]
  const audio = audioLine.split('Audio: ')[1]?.split(' ')[0]
  const field = (line, unit) => Number.parseFloat(line.split(',').find(item => item.trim().endsWith(unit))) || null
  const transfer = ['iec61966-2-1','bt709'].find(name => videoLine.includes('bt709/bt709/'+name))
  return {
    ...(transfer ? {transfer} : {}),
    codec: codec === 'h264' ? 'H.264' : codec?.toUpperCase(),
    videoKbps: field(videoLine, ' kb/s'),
    audio: audio?.toUpperCase(),
    sampleRate: field(audioLine, ' Hz'),
  }
}

function readMediaHeader(executable,filename){
  return new Promise((resolve,reject)=>{
    const child=spawn(executable,['-hide_banner','-i',filename],{windowsHide:true})
    let metadata=''
    child.stderr.on('data',chunk=>{metadata=(metadata+chunk).slice(-20000)})
    child.once('error',reject)
    // -i without an output normally exits with status 1. Wait for stderr to drain.
    child.once('close',(_code,signal)=>{
      if (signal) return reject(new Error('读取素材参数已中断'))
      const match=metadata.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
      const duration=match?(Number(match[1])*3600+Number(match[2])*60+Number(match[3])):0
      const streams = metadata.split('\n').filter(line => line.trimStart().startsWith('Stream #'))
      const videoLine = streams.find(line => line.includes('Video:')) || ''
      const audioLine = streams.find(line => line.includes('Audio:')) || ''
      const dimensions=videoLine.split(',').map(field=>field.trim().split(' ')[0].split('x').map(Number))
        .find(parts=>parts.length===2&&parts.every(value=>Number.isInteger(value)&&value>0)) || [0,0]
      const fpsField=videoLine.split(',').map(field=>field.trim()).find(field=>field.endsWith(' fps'))
      const fps=Number(fpsField?.slice(0,-4))
      const copyable=videoLine.includes('Video: h264 ') && videoLine.includes('yuv420p(')
        && !metadata.includes('displaymatrix') && (!videoLine.includes('SAR ') || videoLine.includes('SAR 1:1 '))
      resolve({copyable,encoding:streamEncoding(videoLine,audioLine),hasAudio:Boolean(audioLine),duration:Number.isFinite(duration)?Math.round(duration*1000)/1000:0,
        width:dimensions[0],height:dimensions[1],fps:Number.isFinite(fps)&&fps>0?fps:null})
    })
  })
}

// Share one FFmpeg read across the inspector, export preview and actual export.
// Keep metadata in memory only. The same path can be replaced or edited in place.
const mediaHeaders = new Map()
async function probeMedia(executable,filename,withEncoding = false,checkCopy = false){
  const {dev,ino,size,mtimeNs,ctimeNs} = await fs.stat(filename,{bigint:true}).catch(cause=>{
    mediaHeaders.delete(filename)
    throw new Error('无法读取素材文件，请检查文件是否存在',{cause})
  })
  const version = [executable,dev,ino,size,mtimeNs,ctimeNs].join('|')
  let entry = mediaHeaders.get(filename)
  mediaHeaders.delete(filename)
  if (entry?.version !== version) {
    entry = {version,pending:readMediaHeader(executable,filename)}
  }
  mediaHeaders.set(filename,entry)
  if (mediaHeaders.size > 512) mediaHeaders.delete(mediaHeaders.keys().next().value)
  let info
  try {
    info = await entry.pending
    const {copyable,encoding,...base} = info
    return {...base,...(checkCopy ? {copyable} : {}),...(withEncoding ? encoding : {})}
  } finally {
    const valid = (info?.width && info.height) || (info?.hasAudio && info.duration)
    if (!valid && mediaHeaders.get(filename) === entry) mediaHeaders.delete(filename)
  }
}
function hasAudio(executable,filename){return probeMedia(executable,filename).then(info=>info.hasAudio)}
const filmEncoding = { format:'MP4', codec:'H.264', fps:30, crf:20, subtitleCrf:17, audio:'AAC', sampleRate:48000 }
module.exports={run,cancelAll:()=>{for(const child of children)child.kill()},probeMedia,hasAudio,filmEncoding}
