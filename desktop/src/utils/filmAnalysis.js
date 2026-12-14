import PortraitWorker from './portrait-worker.js?worker'
import { storyApi } from '@/api/story.js'
import { readFilmFilter, filterStrengthAt } from '../../desktop/film-filter.mjs'
import { readPost, postCurves } from '../../desktop/film-post.mjs'
import { atlasCols, lightCorrections, matchChannels, hasTone, toneTables, interpolate, colorMatrix } from '../../desktop/film-grade.mjs'

function listen(media, event, signal) {
  return new Promise((resolve,reject)=>{
    const cancel=()=>done(signal.reason)
    const error=()=>done(Error('画面读取失败'))
    const ok=()=>done()
    const timer=setTimeout(error,20000)
    function done(reason) {
      clearTimeout(timer)
      media.removeEventListener(event,ok)
      media.removeEventListener('error',error)
      signal.removeEventListener('abort',cancel)
      if(reason) reject(reason)
      else resolve()
    }
    signal.addEventListener('abort',cancel,{once:true})
    media.addEventListener(event,ok,{once:true})
    media.addEventListener('error',error,{once:true})
  })
}

async function sample(clip, options, process) {
  const {signal,progress}=options
  signal.throwIfAborted()
  const image=clip.kind==='image'
  const media=image?new Image():document.createElement('video')
  try {
    const ready=listen(media,image?'load':'loadeddata',signal)
    if (!image) { media.muted=true; media.preload='auto' }
    media.src=clip.url
    await ready
    const start=clip.start || 0
    const duration=image ? 0 : Math.min(clip.end,media.duration)-start
    if(!image && !(duration>0)) throw Error('片段没有可分析的画面')
    const count=image ? 1 : options.samples || Math.max(1, Math.min(options.limit, Math.ceil(duration*options.rate)))
    const step=options.samples ? duration/count : Math.max(1/options.rate,duration/count)
    const width=media.videoWidth || media.naturalWidth
    const height=media.videoHeight || media.naturalHeight
    for(let i=0; i<count; i++) {
      signal.throwIfAborted()
      const time=start+step*(i+(options.samples ? .5 : 0))
      if(!image && Math.abs(media.currentTime-time)>.0001) {
        const frame=listen(media,'seeked',signal)
        media.currentTime=time
        await frame
      }
      await process(media,{i,time,start,step,count,width,height})
      progress(Math.round(100*(i+1)/count))
    }
  } finally {
    media.removeAttribute('src')
    if(!image) media.load()
  }
}

function canvas(width,height) {
  const el=document.createElement('canvas')
  el.width=width
  el.height=height
  return el.getContext('2d',{willReadFrequently:true})
}

// Sample the reference after its tonal corrections. Omit grain, mattes
// and diffusion so the match only transfers global colour and contrast.
function referenceColors(look) {
  const post=readPost(look?.post || {})
  const base=postCurves(post).map(c=>c.table.split(' ').map(Number))
  const g=post.grade
  const tones=hasTone(g) ? toneTables(g) : null
  const lut=base.map((row,c)=>Array.from({length:256},(_,i)=>{
    const x=interpolate(row,i/255)
    return tones?interpolate(tones[c],x):x
  }))
  const matrix=colorMatrix({saturation:g?.saturation})
  const filter=readFilmFilter(look?.filter)
  const warmth=look?.warmth || 0
  function mix(rgb,m) {
    return m.map(row=>row[0]*rgb[0]+row[1]*rgb[1]+row[2]*rgb[2])
  }
  return (pixels,i,t)=>{
    const rgb=mix(lut.map((row,c)=>row[pixels[i+c]]),matrix)
    if(filter) {
      const strength=filterStrengthAt(filter,t)
      mix(rgb,filter.preset.rgb).forEach((v,c)=>{rgb[c]+=(v-rgb[c])*strength})
    }
    rgb[0]+=warmth*(rgb[0]*.08+rgb[1]*.04)
    rgb[2]+=warmth*(rgb[1]*.05-rgb[2]*.18)
    for(let c=0;c<3;c++) pixels[i+c]=rgb[c]*255
  }
}

async function stats(clip,signal,progress,useLook=false) {
  const apply=useLook && clip.look && referenceColors(clip.look)
  const bins=[0,1,2].map(()=>new Uint32Array(256))
  const ctx=canvas(96,54)
  let count=0
  await sample(clip,{signal,progress,samples:5},(frame,{time})=>{
    ctx.drawImage(frame,0,0,96,54)
    const rgba=ctx.getImageData(0,0,96,54).data
    for(let i=0;i<rgba.length;i+=4) {
      if(apply) apply(rgba,i,time)
      if(Math.max(rgba[i],rgba[i+1],rgba[i+2])<8 || Math.min(rgba[i],rgba[i+1],rgba[i+2])>249) continue
      for(let c=0;c<3;c++) bins[c][rgba[i+c]]++
      count++
    }
  })
  if(!count) throw Error('画面过暗或过亮，无法匹配')
  return bins.map(row=>[.08,.5,.92].map(p=>{
    let acc=0
    return row.findIndex(v=>(acc+=v)>=count*p)/255
  }))
}

export async function matchShot(source,target,signal,progress) {
  const a=await stats(source,signal,v=>progress(Math.round(v*.5)))
  const b=await stats(target,signal,v=>progress(50+Math.round(v*.5)),true)
  return {match:{name:target.name,channels:matchChannels(a,b)},strength:.65}
}

export async function analyzeLight(clip,signal,progress) {
  const values=[]
  const ctx=canvas(48,27)
  await sample(clip,{signal,progress,rate:30,limit:108001},frame=>{
    ctx.drawImage(frame,0,0,48,27)
    const rgba=ctx.getImageData(0,0,48,27).data
    let sum=0
    for(let i=0;i<rgba.length;i+=4) sum+=.2126*rgba[i]+.7152*rgba[i+1]+.0722*rgba[i+2]
    values.push(sum/(48*27))
  })
  return {light:{source:clip.url,start:clip.start,values:lightCorrections(values)},flicker:.75}
}

function segment(worker,frame,time,signal,faceOnly=false) {
  signal.throwIfAborted()
  return new Promise((resolve,reject)=>{
    const abort=()=>finish(signal.reason)
    const timer=setTimeout(()=>finish(Error('人像分析超时')),60000)
    function finish(error,data) {
      clearTimeout(timer)
      signal.removeEventListener('abort',abort)
      worker.onmessage=worker.onerror=null
      if(error) reject(error)
      else resolve(data)
    }
    worker.onerror=()=>finish(Error('人像分割引擎启动失败'))
    worker.onmessage=({data})=>finish(data.error?Error('人像分割失败 · '+data.error):null,data)
    signal.addEventListener('abort',abort,{once:true})
    worker.postMessage({frame,time,faceOnly},[frame])
  })
}

export async function trackPeople(clip,signal,progress) {
  const worker=new PortraitWorker()
  let atlas, track, detected=false
  try {
    await sample(clip,{signal,progress,rate:12,limit:1440},async (media,{i,time,start,count,step,width,height})=>{
      const cols=atlasCols(count)
      if (!atlas) {
        const scale=192/Math.max(width,height)
        track={source:clip.url,width:Math.max(2,Math.round(width*scale)),height:Math.max(2,Math.round(height*scale)),start,count,step}
        atlas=canvas(track.width*cols,track.height*Math.ceil(count/cols))
      }
      const frame=await createImageBitmap(media,{resizeWidth:track.width,resizeHeight:track.height,resizeQuality:'high'})
      const result=await segment(worker,frame,Math.round(time*1000),signal)
      if(result.width!==track.width || result.height!==track.height) throw Error('人像遮罩尺寸不符')
      if(result.area>.012) detected=true
      atlas.putImageData(new ImageData(result.pixels,result.width,result.height),i%cols*track.width,Math.floor(i/cols)*track.height)
    })
    if (!detected) throw Error('没有识别到人物')
    const blob=await new Promise(resolve=>atlas.canvas.toBlob(resolve,'image/png'))
    if(!blob) throw Error('人像遮罩保存失败')
    signal.throwIfAborted()
    const media=await storyApi.uploadMedia(new File([blob],'人物跟踪.png',{type:'image/png'}),'film-mask')
    return {track:{...track,url:media.url},skin:.65}
  } finally {
    worker.terminate()
  }
}

// One decision per lyric, based on the face channel on both sides of the
// frame. Keep that decision in the draft for deterministic offline export.
export async function captionFaceSides(clips,cues,style,ratio,signal,progress) {
  const ranges=clips.filter(c=>c.videoUrl && cues.some(q=>q.start<c.start+c.duration && q.end>c.start))
  if(!ranges.length) throw Error('暂无可分析的视频')
  const worker=new PortraitWorker()
  const scores=new Map()
  const [rw,rh]=String(ratio || '16:9').split(':').map(Number)
  const aspect=rw/rh || 16/9
  const half=(style.size*.8+12)/1080
  let clock=0
  try {
    for (const [index,c] of ranges.entries()) {
      const from=c.trimStart || 0
      const speed=c.speed || 1
      const overlapping=cues.filter(q=>q.start<c.start+c.duration && q.end>c.start)
      await sample({url:c.videoUrl,start:from,end:from+c.duration*speed},
        {signal,samples:Math.min(90,Math.ceil(c.duration*2)),progress:p=>progress(Math.round((100*index+p)/ranges.length))},
        async (media,{time,width,height})=>{
          const at=c.start+(time-from)/speed
          const active=overlapping.filter(q=>q.start<=at && q.end>at)
          if (!active.length) return
          const frame=await createImageBitmap(media,{resizeWidth:192,resizeHeight:Math.max(2,Math.round(192*height/width))})
          const {pixels,width:w,height:h}=await segment(worker,frame,++clock,signal,true)
          const fitX=Math.min(1,width/height/aspect),fitY=Math.min(1,aspect*height/width)
          for (const cue of active) {
            const pair=scores.get(cue.id) || [0,0]
            const extent=Math.min(.36,Array.from(cue.text).length*(style.size+style.spacing)/2160)
            const hits=[0,0]
            for(let i=0;i<w*h;i++){
              const face=pixels[4*i+2]
              if(face<175) continue
              const y=.5+((Math.floor(i/w)+.5)/h-.5)*fitY
              if(Math.abs(y-style.y/100)>extent) continue
              const x=.5+(((i%w)+.5)/w-.5)*fitX*(c.mirrorX?-1:1)
              if(Math.abs(x-style.x/100)<half) hits[0]++
              if(Math.abs(x-1+style.x/100)<half) hits[1]++
            }
            scores.set(cue.id,hits.map((n,i)=>Math.max(pair[i],n/(w*h))))
          }
        })
    }
    return Object.fromEntries([...scores].filter(([, [here,other]])=>here>.003 && here>other*1.5).map(([id])=>[id,true]))
  } finally { worker.terminate() }
}
