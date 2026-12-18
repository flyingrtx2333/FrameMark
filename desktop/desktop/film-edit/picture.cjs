const {randomUUID}=require('node:crypto')
const {number,sec,run,createAsset}=require('./sources.cjs')
const {filmDimensions}=require('../film-target.mjs')
const {filmLookFilters}=require('../film-look.mjs')
const {speedFilters}=require('./sound.cjs')
const transitions=['whip','dip-black','flash','glow-flash','zoom','blur','dissolve','match-cut']

function readPicture(ctx,p,row,start,index){
  const end=number(row.end,start+1/ctx.fps,3600,'第'+(index+1)+'刀结束时间')
  const length=Math.round(end*ctx.fps)/ctx.fps-start
  const duration=sec(length)
  if(row.shot==='black') return {start,end:start+length,duration,black:true}
  const source=ctx.sources.get(row.shot)
  if(!source?.shot)throw Error('未找到已采用视频 '+row.shot)
  const from=number(row.in??0,0,source.duration,'素材入点')
  const glitch=number(row.glitch??0,0,Math.min(duration,2),'雪花长度')
  const snow=glitch>0&&row.signal==='snow'
  const original=p.originalSpeed===true
  const limit=source.duration+(snow?glitch:0)
  if(original&&from+length>limit+.002)throw Error(row.shot+' 原速素材不足，需提前入点或调整断讯时长')
  const to=original?Math.min(source.duration,sec(from+length)):
    Math.min(source.duration,number(row.out??from+length*(row.speed??1),from+.01,source.duration+.06,row.shot+' 素材出点'))
  const speed=original?1:number((to-from)/length,.25,4,'镜头速度')
  if(original){row.out=to;row.speed=1}
  const volume=number(row.volume??1,0,2,'原声音量')
  const keys=(row.keys||[]).map(([t,z,x=.5,y=.5])=>[number(t,0,duration+.002),number(z,1,8,'推镜倍率'),number(x,0,1),number(y,0,1)])
  if(keys.length>20||keys.some((k,i)=>i&&k[0]<=keys[i-1][0])) throw Error('推镜关键帧须按时间升序，最多20个')
  const softness=number(row.softness??p.softness??0,0,2,'柔化')
  if(row.transition&&!transitions.includes(row.transition))throw Error('未知转场 '+row.transition)
  const look={frame:p.frame,grain:number(p.grain??0,0,1),vignette:number(p.vignette??0,0,1),post:{
    temperature:number(p.temperature??0,-1,1),contrast:number(p.contrast??0,-1,1),
    grade:{saturation:number(p.saturation??0,-1,1),exposure:number(row.exposure??0,-1,1),
      texture:number(p.texture??0,0,1),stock:number(p.stock??1,0,2)}}}
  if(row.focus){
    const {blur,radius,points}=row.focus
    if(!Array.isArray(points)||!points.length||points.length>48)throw Error('移焦需1至48个关键帧')
    Object.assign(look.post,{blur:number(blur,0,1),radius:number(radius,.08,1),
      points:points.map(([t,x,y])=>({t:number(t,0,duration+.002),x:number(x,0,1),y:number(y,0,1)}))})
  }
  return {source,start,end:start+length,from,to,duration,speed,volume,keys,glitch,snow,softness,look,
    transition:row.transition,span:number(row.span??.22,.2,1)}
}

// A rendered take lets the normal player, editor and export share the same sub-pixel crop.
// Keep the recipe with the asset for subsequent agent revisions.
function interpolate(keys,index,fps){
  let expr=String(keys.at(-1)[index])
  for(let i=keys.length-2;i>=0;i--){
    const a=keys[i],b=keys[i+1],t='on/'+fps
    expr='if(lt('+t+','+b[0]+'),'+a[index]+'+('+b[index]+'-'+a[index]+')*clip(('+t+'-'+a[0]+')/'+(b[0]-a[0])+',0,1),'+expr+')'
  }
  return expr
}
async function picture(ctx,row,quiet){
  const {source,from,to,duration,speed,volume,keys,glitch,softness,look}=row
  const base={id:randomUUID(),kind:'video',full:false,start:0,end:duration,speed:1,volume,muted:!volume}
  if(row.black)return {...base,kind:'color',volume:0,muted:true}
  const clip={...base,segmentId:source.shot.id,look}
  const {fps}=ctx
  const [w,h]=filmDimensions(ctx.edge,ctx.ratio)
  const matte=look.frame!=='source'
  if(!matte&&!row.removes&&!source.history&&!keys.length&&!glitch&&!softness&&!look.post.points&&!(quiet&&volume))return {...clip,start:from,end:to,speed}
  const recipe={removes:row.removes,keys,glitch,snow:row.snow,matte,softness,from,to,speed,videoId:source.video.id,quiet}
  const key=JSON.stringify([recipe,look.frame])
  if(ctx.takes.has(key))return {...clip,mediaId:ctx.takes.get(key)}
  const vf=[...require('./dialogue.cjs').spliceFilters(row.removes,false),'settb=AVTB','setpts=(PTS-STARTPTS)/'+speed,'fps='+fps,'tpad=stop_mode=clone:stop_duration='+(glitch+.2)]
  if(keys.length){
    const z=interpolate(keys,1,fps),x=interpolate(keys,2,fps),y=interpolate(keys,3,fps)
    // Allow vertical reframing inside the protected letterbox area.
    const margin=look.frame==='2.39:1'?Math.max(0,(1-w/h/2.39)/2-.004):0
    const shift=margin ? Math.min(margin,Math.max(-margin,.5-keys[0][3])):0
    vf.push('scale='+w*2+':'+h*2+':force_original_aspect_ratio=increase','crop='+w*2+':'+h*2,
      ...(shift?['pad=iw:ih*2:0:ih/2','crop=iw:ih/2:0:ih*'+(.25-shift/2)]:[]),
      "zoompan=z='"+z+"':x='iw*("+x+"-0.5/zoom)':y='ih*("+y+"+("+shift+")-0.5/zoom)':d=1:s="+w+'x'+h+':fps='+fps)
  }else vf.push('scale='+w+':'+h+':force_original_aspect_ratio=decrease','pad='+w+':'+h+':(ow-iw)/2:(oh-ih)/2')
  if(softness)vf.push('gblur=sigma='+softness)
  if(row.snow){
    const when=":enable='gte(n,"+Math.round((duration-glitch)*fps)+")'"
    vf.push('drawbox=color=0x808080:t=fill'+when,'noise=c0s=98:c0f=t+u'+when,
      'eq=contrast=3:saturation=0'+when)
  }else if(glitch){
    const at=sec(Math.max(0,duration-glitch))
    vf.push("chromashift=cbh=18:crh=-18:enable='gte(t,"+at+")'",
      "crop=iw-48:ih:'24+24*sin(165*t)*gte(t,"+at+")':0",
      'scale='+w+':'+h,
      "geq=lum='lum(mod(X+W+90*sin(132*T+floor(Y/42))*sin(T*93)\\,W)\\,Y)':cb=128:cr=128:enable='gte(t,"+at+")'",
      "eq=contrast=0.04:saturation=0:enable='gte(t,"+sec(at+glitch*.38)+")'",
      "noise=alls=98:allf=t+u:enable='gte(t,"+at+")'",
      "eq=contrast=3:saturation=0:enable='gte(t,"+sec(at+glitch*.38)+")'")
  }
  // Standalone playback of an assistant take must have the same aperture as the timeline.
  vf.push('setsar=1','format=yuv420p',...filmLookFilters({frame:look.frame},w,h))
  const af=[...require('./dialogue.cjs').spliceFilters(row.removes,true),...speedFilters(speed),'aresample=48000','apad','atrim=duration='+duration]
  if(quiet)af.push('afade=t=out:st='+Math.max(0,duration-.105)+':d=0.035')
  const asset=await createAsset(ctx,source.id+' · 构图与动效','video',file=>run(ctx,[
    '-ss',String(from),'-t',String(to-from),'-i',source.file,'-map','0:v:0','-vf',vf.join(','),
    ...(source.hasAudio?['-map','0:a:0','-af',af.join(','),'-c:a','aac','-b:a','256k']:[]),
    '-t',String(duration),'-c:v','libx264','-preset','veryfast','-crf','14',file]),{recipe})
  ctx.takes.set(key,asset.id)
  return {...clip,mediaId:asset.id}
}
module.exports={readPicture,picture,transitions}
