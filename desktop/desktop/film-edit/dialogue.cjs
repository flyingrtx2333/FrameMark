// Keep both clocks on one mapping. Remove only the middle of measured quiet
// intervals and distribute speech uniformly under contiguous cutaways.
const {sec}=require('./sources.cjs')

// A single mic can span several shots. Map the visible pieces back through
// its edit list, including any speech pauses removed under the cutaways.
function syncPictures(c,cuts){
  const sourceTime=t=>{
    let offset=(t-c.start)*c.speed
    for(const [lo,hi] of c.removes||[])if(offset>=lo)offset+=hi-lo
    return c.from+offset
  }
  for(const shot of cuts){
    if(shot.source!==c.source||shot.volume||shot.start<c.start-.012||shot.end-shot.glitch>c.end+.012)continue
    const from=sourceTime(shot.start)
    const to=sourceTime(shot.end)
    if(from>=c.source.duration||to-c.source.duration>shot.glitch*c.speed+.05)continue
    const removes=(c.removes||[]).map(pair=>pair.map(t=>sec(t+c.from-from)))
      .filter(([lo,hi])=>lo>=0&&hi<=to-from+.001)
    Object.assign(shot,{from:Math.max(0,sec(from)),to:Math.min(sec(to),c.source.duration),speed:c.speed,
      removes:removes.length?removes:undefined,linked:true})
  }
}

function dialogueTiming(cues,cuts){
  const voices=cues.filter(c=>c.role==='voice'&&c.source).sort((a,b)=>a.start-b.start)
  const linked=new Map()
  for(const c of voices){
    const shot=cuts.find(k=>k.source===c.source&&Math.abs(k.start-c.start)<.012&&
      Math.abs(k.from-c.from)<.06&&Math.abs(k.end-c.end)<.012)
    if(shot)linked.set(c,shot)
  }
  for(let i=1;i<voices.length;i++){
    const l=voices[i-1],r=voices[i]
    if(l.source!==r.source||Math.abs(l.end-r.start)>.01||Math.abs(l.to-r.from)>.08)continue
    if(!linked.has(l)&&!linked.has(r)&&!l.gain.length&&!r.gain.length&&l.filter===r.filter&&l.volume===r.volume){
      l.end=r.end
      l.to=r.to
      l.speed=(l.to-l.from)/(l.end-l.start)
      l.fadeOut=r.fadeOut
      cues.splice(cues.indexOf(r),1)
      voices.splice(i--,1)
    }
  }
  for(const c of voices){
    const shot=linked.get(c)
    if(shot?.glitch&&c.speed<.94&&c.end-c.start-shot.glitch>.15){
      const length=c.end-c.start-shot.glitch
      c.end=sec(c.start+length)
      c.speed=(c.to-c.from)/length
      shot.speed=c.speed
      c.gain=c.gain.filter(([t])=>t<=length)
    }
    if(c.speed<=1.08) continue
    const removes=[]
    let excess=c.to-c.from-(c.end-c.start)*1.06
    for(const [start,end] of c.source.gaps||[]){
      const lo=Math.max(c.from,start)+.066,hi=Math.min(c.to,end)-.075
      const take=Math.min(excess,hi-lo)
      if(take<.08)continue
      removes.push([sec(lo-c.from),sec(lo+take-c.from)])
      excess-=take
    }
    if(!removes.length)continue
    c.speed=(c.to-c.from-removes.reduce((s,[a,b])=>s+b-a,0))/(c.end-c.start)
    c.removes=removes
    if(shot)Object.assign(shot,{speed:c.speed,removes})
  }
  for(const cue of voices)syncPictures(cue,cuts)
}
function spliceFilters(removes,audio){
  if(!removes?.length)return []
  const condition=removes.map(([a,b])=>'between(t,'+a+','+b+')').join('+')
  return audio?['aresample=48000','asetnsamples=n=240:p=0',"aselect='not("+condition+")'",'asetpts=N/SR/TB']:
    ["select='not("+condition+")'",'setpts=N/FRAME_RATE/TB']
}
module.exports={dialogueTiming,spliceFilters}
