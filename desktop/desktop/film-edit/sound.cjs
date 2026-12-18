const {randomUUID}=require('node:crypto')
const fs=require('node:fs/promises')
const {number,run,createAsset,sec}=require('./sources.cjs')
const {renderSound}=require('../film-sound-synth.cjs')
const {mixedAudio}=require('../film-tracks.mjs')
const effects=['hit','click','shutter','scratch','ping','tone','static','hum','wind','riser','pulse','spark','whoosh','chime','knock','rain','drop','step']
const roles={voice:'对白',music:'配乐',effect:'音效',ambience:'环境声'}
const filters={tv:'highpass=f=170,lowpass=f=5100,equalizer=f=1950:t=q:w=1:g=2.2',radio:'highpass=f=340,lowpass=f=3400',background:'lowpass=f=1900',clean:'anull'}
function speedFilters(speed){
  const parts=[]
  while(speed>2){parts.push('atempo=2');speed/=2}
  while(speed<.5){parts.push('atempo=0.5');speed*=2}
  if(speed!==1) parts.push('atempo='+speed)
  return parts
}
function soundPlan(ctx,plan,length){
  const cues=plan.audio||[]
  if(!Array.isArray(cues)||cues.length>30) throw Error('请把独立声音片段合并到30段内')
  return cues.map((raw,i)=>{
    const start=number(raw.start,0,length), end=number(raw.end,start+.02,length+.001)
    const role=raw.role||'effect'
    if(!Object.hasOwn(roles,role))throw Error('未知音轨 '+role)
    const label=String(raw.name||roles[role]).slice(0,70)
    const volume=number(raw.volume??.7,0,2,'音量')
    const fadeIn=number(raw.fadeIn??.004,0,end-start),fadeOut=number(raw.fadeOut??.014,0,end-start)
    const base={start,end,role,label,volume,fadeIn,fadeOut,spoken:raw.spoken,allowPartial:raw.allowPartial===true}
    if(raw.sound){
      if(!effects.includes(raw.sound)||end-start>160) throw Error('不支持的声音 '+raw.sound)
      return {...base,sound:raw.sound,hz:number(raw.hz??880,20,12000,'频率'),pitch:number(raw.pitch??1,.3,3)}
    }
    const source=ctx.sources.get(raw.source)
    if(!source?.hasAudio) throw Error('请指定带声音的分镜或音频编号 '+raw.source)
    const from=number(raw.in??0,0,source.duration)
    const locked=plan.originalSpeed===true&&(source.shot||role==='music')
    const to=number(locked?sec(from+end-start):raw.out??Math.min(source.duration,from+end-start),from+.01,source.duration+.04,'音频 '+raw.source+' 出点')
    if(locked&&role==='voice'&&Number.isFinite(raw.out)&&raw.out>to+.04)
      throw Error(raw.source+' 原速对白需要 '+sec(raw.out-from)+' 秒，只有 '+sec(end-start)+' 秒，请调整剪辑表')
    if(locked)raw.out=to
    const speed=locked?1:number((to-from)/(end-start),.25,4,'音轨变速')
    const filter=raw.filter||'clean'
    if(!Object.hasOwn(filters,filter)) throw Error('音频滤镜无效')
    let prev=-1
    const gain=(raw.gain||[]).map(([t,v])=>{
      prev=number(t,Math.max(0,prev+.001),end-start,'音量关键帧')
      return [t,number(v,0,2,'音量比例')]
    })
    if(gain.length>40)throw Error('音量关键帧过多')
    return {...base,source,from,to,speed,filter,gain}
  })
}
function gainExpression(keys){
  let expr=String(keys.at(-1)[1])
  for(let i=keys.length-2;i>=0;i--){
    const [a,u]=keys[i],[b,v]=keys[i+1]
    expr='if(lt(t,'+b+'),'+u+'+('+v+'-'+u+')*max(0,t-'+a+')/'+(b-a)+','+expr+')'
  }
  return "volume='if(isnan(t),1,"+expr+")':eval=frame"
}
async function renderCue(ctx,c){
  if(c.sound){
    const {wav}=await renderSound({...c,pan:0,level:.7},{speech:[],subs:[],loud:[],reference:-19},ctx.signal)
    return createAsset(ctx,c.label,'audio',file=>fs.writeFile(file,wav))
  }
  const length=sec(c.end-c.start)
  const fx=[...require('./dialogue.cjs').spliceFilters(c.removes,true),...speedFilters(c.speed),filters[c.filter],'aresample=48000','apad','atrim=duration='+length]
  if(c.gain.length)fx.push(gainExpression(c.gain))
  // Leave two full AAC windows silent to prevent codec overlap across the black cut.
  if(c.silenceGuard){
    const stop=Math.max(1,Math.round(length*48000)-2048)
    const fade=Math.min(stop,864)
    fx.push('afade=t=out:ss='+(stop-fade)+':ns='+fade)
  }
  if(c.volume>1)fx.push('volume='+c.volume,'alimiter=limit=.94:level=0:latency=1')
  return createAsset(ctx,c.label,'audio',file=>run(ctx,['-ss',String(c.from),'-t',String(c.to-c.from),'-i',c.source.file,
    '-vn','-af',fx.join(','),'-ac','2','-c:a','pcm_s16le',file]),{sourceAsset:c.source.asset?.id,credit:c.source.asset?.credit,sourceShot:c.source.shot?.id})
}
async function addSounds(ctx,film,cues,offset){
  const tracks={}
  for(const c of cues){
    if(!tracks[c.role]){
      const track={id:randomUUID(),name:roles[c.role],muted:false,volume:1}
      if(c.role==='music')track.scoreRole='music'
      tracks[c.role]=track
      film.audioTracks.push(track)
    }
    const direct=!c.silenceGuard&&!c.removes&&c.source?.asset && Math.abs(c.speed-1)<.00001&&!c.gain.length&&c.filter==='clean'&&c.volume<=1
    const key=JSON.stringify({...c,source:c.source?.id})
    const media=direct?c.source.asset:ctx.takes.get(key)||await renderCue(ctx,c)
    ctx.takes.set(key,media)
    const start=direct?c.from:0
    film.audio.push({id:randomUUID(),trackId:tracks[c.role].id,mediaId:media.id,offset:offset+c.start,start,end:start+c.end-c.start,
      volume:Math.min(c.volume,1),muted:false,fadeIn:c.fadeIn,fadeOut:c.fadeOut,...(c.role==='music'?{scoreRole:'music'}:{})})
  }
  if(mixedAudio(film).filter(a=>!a.muted).length>30)throw Error('剪辑音轨超过30段')
}
module.exports={soundPlan,addSounds,effects,speedFilters}
