const fs = require('node:fs/promises')
const path = require('node:path')
const {promisify} = require('node:util')
const exec = promisify(require('node:child_process').execFile)
const {encoderArgs} = require('./film-encoder.cjs')
const {cacheKey,fileStamp} = require('./film-export-cache.cjs')
const {transitionFilters,dissolveGraph} = require('./film-transitions.cjs')
const {layerAt,underLayer}=require('./film-adjustment.mjs')
const {applyLayer}=require('./film-adjustment-render.cjs')
const {filmLookFilters} = require('./film-look.mjs')
const {loadGradeMask} = require('./film-grade-render.cjs')
const {postRender} = require('./film-post-render.cjs')
const {interpolateClip} = require('./film-rife.cjs')

function sourceArgs(item) {
  return [...(item.start ? ['-ss',String(item.start)] : []),
    ...(!item.isUntrimmedEnd ? ['-t',String(item.effectiveEnd-item.start)] : []),'-i',item.input]
}

// Copy only a complete matching set of CFR H.264 streams. Mixing arbitrary
// bitstreams in the same MP4 can leave a decoder with stale SPS/PPS at a cut.
async function canCopyVideo({ffmpeg,inputs,preview,range,windows,captions}) {
  const {width,height,fps} = preview
  if (windows.length || captions || inputs.some(({input,clip,image,speed,start,length,probe,interpolate}) =>
    !input || image || interpolate || speed!==1 || start || clip.mirrorX || clip.look?.post ||
    filmLookFilters(clip.look,width,height).length || !probe.copyable || probe.width!==width ||
    probe.height!==height || probe.fps!==fps || Math.abs(probe.duration-length)>.0051)) return false
  if (range && (range.start!==range.origin || Math.round(range.end*fps)!==inputs.at(-1).firstFrame+Math.round(inputs.at(-1).length*fps))) return false
  let header
  for (const {input,length} of inputs) {
    const count=Math.round(length*fps)
    if (count>20000) return false
    try {
      const {stdout}=await exec(ffmpeg,['-nostdin','-v','error','-i',input,'-map','0:v:0','-c:v','copy','-f','framecrc','-'],
        {windowsHide:true,maxBuffer:4*1024*1024})
      const lines=stdout.trim().split(/\r?\n/)
      const codec=lines.find(line=>line.startsWith('#extradata'))
      const timebase=Number(lines.find(line=>line.startsWith('#tb 0: 1/'))?.split('/')[1])
      const packets=lines.filter(line=>line.startsWith('0,'))
      const signature=[codec,timebase,packets[0]?.split(',')[1]].join(':')
      if (!codec || !timebase || packets.length!==count || (header && header!==signature)) return false
      header=signature
      const pts=packets.map(line=>Number(line.split(',')[2])).sort((a,b)=>a-b)
      if (pts.some((value,i)=>value*fps!==i*timebase)) return false
    } catch { return false }
  }
  return true
}

// Source audio is always taken from the selected version, on exactly the same
// frame boundaries as the picture. Keep PCM until the final mix to avoid AAC priming.
async function clipAudio(ctx,row) {
  const {item,stamp,skip,count,index}=row
  const {clip,probe,speed}=item
  const {cache,temporary,run,ffmpeg,preview:{fps}}=ctx
  const file=path.join(temporary,index+'.wav')
  const audible=probe.hasAudio && item.start<item.actualDuration && !clip.muted && clip.volume!==0
  const volume=Math.max(0,Math.min(2,Number(clip.volume??1)))
  const key=cacheKey('pcm',fps,count,audible ? [stamp,item.start,item.effectiveEnd,speed,skip,volume] : null)
  if (await cache.read(key,file)) return file
  const filters=[]
  if (audible) {
    let factor=speed
    while(factor<.5){filters.push('atempo=0.5');factor/=.5}
    while(factor>2){filters.push('atempo=2');factor/=2}
    if (factor!==1) filters.push('atempo='+factor)
    if (volume!==1) filters.push('volume='+volume)
  }
  const start=audible ? Math.round(skip*48000/fps) : 0
  const end=start+Math.round(count*48000/fps)
  filters.push('aresample=48000','apad=whole_len='+end,`atrim=start_sample=${start}:end_sample=${end}`,'asetpts=PTS-STARTPTS')
  const args=audible ? sourceArgs(item) : ['-f','lavfi','-i','anullsrc=r=48000:cl=stereo']
  await run(ffmpeg,['-nostdin',...args,'-map','0:a:0','-af',filters.join(','),'-c:a','pcm_s16le','-ac','2',file])
  await cache.save(key,file)
  return file
}

async function motionInput(ctx,row,progress) {
  const {ffmpeg,run,cache,remote,preview:{fps},temporary}=ctx
  const {item,stamp,index}=row
  const key=cacheKey('RIFE 4.6',stamp,!!remote,item.start,item.effectiveEnd,item.speed,item.length,fps)
  const file=path.join(temporary,'motion-'+index+'.mp4')
  const hit=await cache.read(key,file)
  if (hit) return {args:['-i',file],motion:{...hit.motion,cached:true}}
  const work=await fs.mkdtemp(path.join(temporary,'rife-'))
  const result=await interpolateClip({item,fps,directory:work,ffmpeg,run,remote,progress})
  const motion={frames:result.frames,cuts:result.cuts}
  let args,lossless
  if (result.video) {
    await cache.save(key,result.video,motion,'motion')
    args=['-i',result.video]
  } else {
    args=['-framerate',String(fps),'-start_number','1','-i',result.sequence]
    // Keep a compact reusable lossless YUV intermediate, never the PNG tree.
    const space=await fs.statfs(work)
    if (cache.enabled && space.bavail*space.bsize>4*1024**3 && item.probe.width*item.probe.height*result.frames<4e9) {
      lossless={key,file:path.join(work,'motion.mp4')}
    }
  }
  return {args,work,motion,lossless}
}

async function sourceGraph(ctx,row,progress) {
  const {preview:{width,height,fps},ffmpeg}=ctx
  const {item,fx}=row
  const {input,clip,image,start,speed,length}=item
  const empty=!input || (!image && start>=item.actualDuration)
  const motion=item.interpolate ? await motionInput(ctx,row,progress) : null
  const args=motion?.args ?? (empty ? ['-f','lavfi','-i',`color=c=black:s=${width}x${height}:r=${fps}:d=${length}`]
    : image ? ['-f','image2','-framerate',String(fps),'-i',input] : sourceArgs(item))
  const look=underLayer(clip.look,row.layer)
  const atlas=empty ? null : await loadGradeMask(look?.post,input,ffmpeg)
  const post=postRender(empty ? null : look?.post,{width,height,start,speed,length,fps,input:1,atlas,mirrorX:clip.mirrorX===true})
  const chain=['settb=AVTB','setpts=(PTS-STARTPTS)/'+(empty||motion?1:speed)]
  if (!empty && clip.mirrorX===true) chain.push('hflip')
  chain.push(`scale=${width}:${height}:force_original_aspect_ratio=decrease`,`pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
    'setsar=1','format=yuv420p',`tpad=stop_mode=clone:stop_duration=${length}`,
    'fps='+fps, ...post.filters,...filmLookFilters({...look,frame:'source'},width,height,start,speed),...fx,
    ...filmLookFilters({frame:clip.look?.frame},width,height))
  return {...motion,args:[...args,...post.args],frames:post.frames,graph:'[0:v:0]'+chain.join(',')}
}

// Produce a clean master and a titled version directly from the same filtered
// frames. A subtitle edit only invalidates the titled clips it intersects.
async function encodePictures(ctx,row,{key,base=false,graph}) {
  const {cache,temporary,codec,preview,run,ffmpeg}=ctx
  const {fps}=preview
  const {index,item}=row
  const skip=base?0:row.skip, count=base?Math.round(item.length*fps):row.count
  const caption=base?null:row.caption
  const clean=path.join(temporary,(base?'base-':'clean-')+index+'.mp4')
  const title=caption ? path.join(temporary,'title-'+index+'.mp4') : clean
  const cleanKey=cacheKey('picture',key,skip,count)
  const titleKey=caption && cacheKey('title',cleanKey,caption,item.firstFrame+skip)
  const cleanHit=await cache.read(cleanKey,clean)
  const titleHit=caption && await cache.read(titleKey,title)
  if (cleanHit && (!caption || titleHit)) {
    return {clean,title,hit:true,motion:cleanHit.motion && {...cleanHit.motion,cached:true}}
  }
  const source=await graph()
  const chain=[source.graph,`trim=start_frame=${skip}:end_frame=${skip+count}`,'settb=1/'+fps,'setpts=PTS-STARTPTS','format=yuv420p']
  if(!base)applyLayer(source,chain,row.layer,item.clip.look?.frame,item.firstFrame+skip,count,preview)
  const outputs=[]
  function output(name,file,crf) {
    outputs.push('-map',name,'-an','-r',String(fps),'-frames:v',String(count),...encoderArgs(codec,crf,preview),file)
  }
  const burn=caption && !titleHit
  if (!cleanHit) output('[clean]',clean,preview.baseCrf)
  if (burn) {
    const name=caption.file
    await fs.writeFile(path.join(temporary,name),caption.text)
    if (!cleanHit) chain.push('split[clean][forTitle];[forTitle]null')
    chain.push('setpts=PTS+'+(item.firstFrame+skip),caption.filter,'setpts=PTS-STARTPTS[title]')
    output('[title]',title,preview.crf)
  } else chain.push('null[clean]')
  // Decode the PNG sequence once for both the export and reusable intermediate.
  if (source.lossless) outputs.push('-map','0:v:0','-an','-c:v','libx264','-qp','0','-preset','ultrafast',
    '-pix_fmt','yuv420p',source.lossless.file)
  await run(ffmpeg,['-nostdin',...source.args,'-filter_complex',chain.join(','),...outputs],
    time=>ctx.progress(index,(item.interpolate ? .9 : 0)+Math.min(1,time/item.length)*(item.interpolate ? .1 : 1)),temporary,source.frames)
  if (!cleanHit) await cache.save(cleanKey,clean,source.motion)
  if (burn) await cache.save(titleKey,title)
  if (source.lossless) await cache.save(source.lossless.key,source.lossless.file,source.motion,'motion')
  if (source.work) await fs.rm(source.work,{recursive:true,force:true})
  return {clean,title,motion:source.motion}
}

async function renderClips(ctx) {
  const {inputs,windows,preview,range,temporary,codec,captionFor,progress}=ctx
  const {width,height,fps}=preview
  const durations=inputs.map(i=>i.length)
  const rows=[]
  const copy=(!ctx.adjustment||ctx.adjustment.enabled===false) && await canCopyVideo({...ctx,captions:!!captionFor})
  const stats={copied:0,cached:0,encoded:0}
  const interpolated=[]
  for (const [index,item] of inputs.entries()) {
    const enter=windows.find(w=>w.index===index-1), exit=windows.find(w=>w.index===index)
    const fx=transitionFilters(enter,exit,item.length,width,height,fps)
    const edges=[[enter,index-1,true],[exit,index+1,false]].filter(([window])=>window?.type==='dissolve')
    const first=item.firstFrame, last=first+Math.round(item.length*fps)
    const from=range ? Math.max(first,Math.round(range.start*fps)) : first
    const to=range ? Math.min(last,Math.round(range.end*fps)) : last
    const stamp=await fileStamp(item.input)
    const {clip}=item
    const mask=clip.look?.post?.grade?.track?.url
    const matte=mask && item.input ? await fileStamp(path.join(path.dirname(item.input),path.basename(mask))).catch(()=>null) : null
    const layer=layerAt(ctx.adjustment,clip)
    const key=cacheKey('visual-aperture',layer&&[layer,first],stamp,width,height,fps,codec,preview.baseCrf,item.start,item.effectiveEnd,
      item.length,item.speed,item.planned,item.image,item.interpolate,!!(item.interpolate && ctx.remote),!!clip.mirrorX,clip.look,matte,fx)
    const row={item,index,stamp,key,fx,edges,layer,skip:from-first,count:Math.max(0,to-from),caption:to>from && captionFor?.(from/fps,to/fps)}
    rows.push(row)
    progress(index,0)
    if (row.count) row.audio=await clipAudio(ctx,row)
    if (copy) {
      // Strip non-video streams before concat so source audio layouts never affect the edit.
      const file=path.join(temporary,index+'.mp4')
      await ctx.run(ctx.ffmpeg,['-nostdin','-i',item.input,'-map','0:v:0','-c:v','copy','-an',file])
      row.video={clean:file,title:file}
    } else if (row.count || edges.length) {
      row.video=await encodePictures(ctx,row,{key,base:!!edges.length,
        graph:()=>sourceGraph(ctx,row,t=>progress(index,.9*t,Math.round(t*100)))})
      if (row.video.motion) interpolated.push({clipId:clip.id,...row.video.motion})
    }
    progress(index,1)
  }
  const sources=rows.map(r=>r.video?.clean)
  const selected=rows.filter(r=>r.count)
  for (const row of selected) {
    if (row.edges.length) {
      const key=cacheKey('dissolve',row.key,row.edges.map(([w,i,starts])=>[w.half,rows[i].key,starts]))
      row.video=await encodePictures(ctx,row,{key,graph:()=>dissolveGraph(row.index,row.edges,sources,durations,fps)})
    }
    stats[copy?'copied':row.video.hit?'cached':'encoded']++
  }
  async function list(name, pick) {
    const file=path.join(temporary,name+'.txt')
    await fs.writeFile(file,selected.map(row=>`file '${path.basename(pick(row))}'\nduration ${row.count/fps}`).join('\n'))
    return file
  }
  return {stats,interpolated,clean:await list('clean',r=>r.video.clean),audio:await list('audio',r=>r.audio),
    title:captionFor && await list('title',r=>r.video.title)}
}

module.exports = {renderClips}
