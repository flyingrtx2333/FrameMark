const {randomUUID}=require('node:crypto')
const {sec,number}=require('./sources.cjs')
const {soundPlan,addSounds}=require('./sound.cjs')
const {picture,readPicture}=require('./picture.cjs')
const {captionStyle}=require('../film-captions.mjs')
const {filmTracks}=require('../film-tracks.mjs')
const {filmDimensions}=require('../film-target.mjs')
const {filmLookInsets}=require('../film-look.mjs')
const {storyboardFilmClips}=require('../film-storyboard.mjs')

function validate(ctx,p){
  if(!Array.isArray(p.cuts)||!p.cuts.length||p.cuts.length>200)throw Error('缺少有效剪辑表 cuts')
  if(!['source','2.39:1','4:3'].includes(p.frame))throw Error('请选择画幅 frame')
  const count=ctx.current.inputs.length
  for(const n of [p.first,p.last]){
    if(!Number.isInteger(n)||n<1||n>count)throw Error('first、last 是被替换的现有片段序号 1 至 '+count)
  }
  if(p.last<p.first)throw Error('替换范围倒置')
  let end=0
  const cuts=p.cuts.map((row,i)=>{
    const cut=readPicture(ctx,p,row,end,i)
    end=cut.end
    return cut
  })
  if(Math.abs(number(p.duration,.03,3600)-end)>.501/ctx.fps)throw Error('计划总长与剪辑结束点不一致')
  const silence=cuts.at(-1).black?cuts.at(-1).duration:0
  const cues=soundPlan(ctx,p,end)
  if(p.continuousMusic===true){
    const music=cues.filter(c=>c.role==='music')
    const m=music[0]
    if(music.length!==1||!m.source||m.start!==0||Math.abs(m.end-(end-silence))>.001||
      !m.volume||m.gain.some(([t,g])=>g===0&&t<m.end-.001))throw Error('请只用一条足够长的完整配乐铺到静黑前，全程增益需大于零')
  }
  for(const c of cues){
    if(c.start>=end-silence-.04)throw Error('声音不应起于尾部静黑')
    if(silence && c.end>end-silence-.08){
      if(c.role==='music'&&p.continuousMusic){c.silenceGuard=true;continue}
      const next=sec(end-silence-.08)
      if(next<=c.start)throw Error('末尾声音开始过晚')
      if(c.source)c.to=c.from+(next-c.start)*c.speed
      c.end=next
      c.fadeOut=Math.min(c.end-c.start,Math.max(.035,c.fadeOut))
    }
  }
  const captions=(p.captions||[]).map(c=>{
    const start=number(c.start,0,end-silence)
    const stop=number(c.end,start+.015,end-silence+.002)
    if(typeof c.text!=='string'||!c.text.trim()||c.text.length>500)throw Error('字幕文本无效')
    return {id:randomUUID(),start,end:stop,text:c.text,spoken:c.spoken,role:c.role==='location'?'location':'dialogue'}
  })
  require('./dialogue.cjs').dialogueTiming(cues,cuts)
  if(p.originalSpeed&&cuts.some(c=>!c.black&&(c.speed!==1||c.removes)))throw Error('原速模式禁止压缩对白停顿或改变播放速度')
  return {cuts,cues,captions,length:end,silence}
}

function outside(items,a,b,delta,audio){
  const parts=[]
  for(const item of items||[]){
    const left=audio?item.offset:item.start
    const right=left+item.end-item.start
    function keep(from,to,move){
      if(to-from<.001)return
      const start=audio?item.start+from-left:from+move
      parts.push({...item,start,end:start+to-from,...(audio?{offset:from+move}:{}),
        ...(from>left?{id:randomUUID()}:{} )})
    }
    keep(left,Math.min(a,right),0)
    keep(Math.max(b,left),right,delta)
  }
  return parts
}

function addCaptions(ctx,film,rows,start,p){
  const [width,height]=filmDimensions(ctx.edge,ctx.ratio)
  const {y,x}=filmLookInsets({frame:p.frame},width,height)
  const cinema=p.captionDesign==='letterbox'
  const upper=cinema&&p.titleInMatte&&y>0
  for(const role of ['dialogue','location']){
    const cues=rows.filter(c=>c.role===role)
    if(!cues.length)continue
    const loc=role==='location'
    const track={id:randomUUID(),role,name:loc?'场景题字':'对白',hidden:false,
      style:captionStyle({size:loc?36:44,spacing:loc?2:1,color:'#f1f6ff',bold:true,outline:3,shadow:2.6,
        alignLeft:loc,x:loc?5+100*x/width:50,y:loc?6+100*y/height:93-100*y/height,
        ...(cinema?{size:loc?34:40,color:'#ffffff',opacity:loc ? .85 : 1,bold:false,outline:0,
          shadow:loc&&!upper?2.5:0,shadowBlur:loc&&!upper?5:0,y:loc?(upper?50*y/height:5+100*y/height):y?100-50*y/height:93}:{}),
        animation:['fade','letters','write'].includes(p.animation)?p.animation:'none'})}
    film.subtitleTracks.push(track)
    for(const c of cues)film.subtitles.push({id:c.id,text:c.text,start:c.start+start,end:c.end+start,trackId:track.id})
  }
}
async function assemble(ctx,p,validated){
  const {episode,current,film:old,fps}=ctx
  const {cuts,captions,cues,length}=validated
  const clips=storyboardFilmClips(episode.segments,old)
  const left=clips.findIndex(c=>c.id===current.inputs[p.first-1].clip.id)
  const right=clips.findIndex(c=>c.id===current.inputs[p.last-1].clip.id)
  if(left<0||right<left)throw Error('原时间线片段已改变')
  const a=current.inputs[p.first-1].firstFrame/fps,b=current.preview.clipEnds[p.last-1]
  const delta=length-(b-a)
  const keep=new Set(clips.filter((_,i)=>i<left||i>right).map(c=>c.id))
  const film={...old,revision:randomUUID(),fps,ratio:ctx.ratio,targetShortEdge:ctx.edge,
    storyboardIds:episode.segments.map(s=>s.id),exportRange:{start:a,end:a+length},
    transitions:(old?.transitions||[]).filter(t=>keep.has(t.fromClipId)&&keep.has(t.toClipId)),
    subtitles:outside(old?.subtitles,a,b,delta,false),audio:outside(old?.audio,a,b,delta,true)}
  delete film.rifeFps
  film.audioTracks=film.audio.length?[...filmTracks(old,'audio')]:[]
  film.subtitleTracks=film.subtitles.length?[...filmTracks(old,'subtitle')]:[]
  const part=[]
  for(const [i,row] of cuts.entries()){
    ctx.update({message:'剪辑与构图 '+(i+1)+'/'+cuts.length,progress:30+Math.round(22*i/cuts.length)})
    part.push(await picture(ctx,row,cuts[i+1]?.black))
    const prev=cuts[i-1]
    if(prev?.transition&&!prev.black&&!row.black)film.transitions.push({fromClipId:part[i-1].id,toClipId:part[i].id,
      type:prev.transition,duration:prev.transition==='match-cut'?0:prev.span,sound:false,direction:'left'})
  }
  film.clips=[...clips.slice(0,left),...part,...clips.slice(right+1)]
  if(old?.adjustment?.clipIds){
    const ids=new Set(old.adjustment.clipIds)
    const clipIds=old.adjustment.clipIds.filter(id=>keep.has(id))
    if(clips.slice(left,right+1).some(c=>ids.has(c.id)))clipIds.push(...part.filter(c=>c.kind!=='color').map(c=>c.id))
    film.adjustment={...old.adjustment,clipIds}
  }
  addCaptions(ctx,film,captions,a,p)
  ctx.update({message:'原声、配乐与音效混音',progress:53})
  await addSounds(ctx,film,cues,a)
  return film
}
module.exports={assemble,validate}
