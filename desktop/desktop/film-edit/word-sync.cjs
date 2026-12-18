// Keep the multimodal model's word clock even when scripts, spacing and punctuation differ.
const {sec}=require('./sources.cjs')
const {hearClips}=require('../film-speech.cjs')
const segmenter=new Intl.Segmenter(undefined,{granularity:'word'})
function plain(s){
  return Array.from(segmenter.segment(String(s||'').normalize('NFKC').toLowerCase()))
    .filter(x=>x.isWordLike).map(x=>x.segment).join('').replaceAll("'","").replaceAll("’","")
}
function transcript(tokens){
  let text=''
  const times=[],ends=[]
  for(const token of tokens){
    const part=plain(token.text)
    text+=part
    for(let i=0;i<part.length;i++){times.push(token.time);ends.push(token.end)}
  }
  return {text,times,ends}
}
function find(track,phrase,near){
  const key=plain(phrase)
  if(!key)return
  let best
  for(let i=track.text.indexOf(key);i>=0;i=track.text.indexOf(key,i+1)){
    const start=track.times[i],last=track.times[i+key.length-1]
    if(!best||Math.abs(start-near)<Math.abs(best.start-near))best={start,last,end:track.ends[i+key.length-1]}
  }
  if(best||key.length<7)return best
  // Allow one recognition error (e.g. a dropped inflection), retaining the
  // decoded word timestamps rather than interpolating across pauses.
  for(let i=0;i<track.text.length;i++){
    let a=0
    while(a<key.length&&key[a]===track.text[i+a])a++
    for(const [skip,extra] of [[1,1],[0,1],[1,0]]){
      const len=key.length-skip+extra
      if(i+len>track.text.length||track.text.slice(i+a+extra,i+len)!==key.slice(a+skip))continue
      const start=track.times[i],last=track.times[i+len-1]
      if(!best||Math.abs(start-near)<Math.abs(best.start-near))best={start,last,end:track.ends[i+len-1]}
    }
  }
  return best
}
function covers(c,t){
  const middle=(t.start+t.end)/2
  return t.role!=='location'&&middle>=c.start&&middle<c.end
}
function audible(v){
  const rows=v.cues.filter(c=>c.role==='voice'&&c.volume!==0)
  for(const c of v.cuts){
    if(!c.source?.hasAudio||!c.volume)continue
    if(v.captions.some(t=>covers(c,t)&&!rows.some(other=>covers(other,t))))rows.push(c)
  }
  return rows.sort((a,b)=>a.start-b.start)
}
function preflight(v){
  const checks=[]
  const voices=audible(v)
  for(const c of v.cues){
    if(c.role==='voice'&&c.volume&&!c.spoken&&!v.captions.some(t=>t.spoken&&t.start<c.end&&t.end>c.start))
      throw Error('请填写 '+c.label+' 的 spoken 原文，用于核对原速发音时长')
  }
  for(const c of voices){
    const rows=v.captions.filter(t=>covers(c,t))
    const phrase=c.spoken||rows.map(t=>t.spoken).filter(Boolean).join(' ')
    if(!phrase||typeof phrase!=='string')continue
    const track=transcript(c.source.words||[])
    const whole=find(track,phrase,c.from)
    const spans=whole?[whole]:rows.map(t=>find(track,t.spoken,c.from+(t.start-c.start)*c.speed)).filter(Boolean)
    if(!whole){
      const units=Array.from(segmenter.segment(phrase)).filter(x=>x.isWordLike).map(x=>x.segment)
      if(units.length>=4){
        const first=find(track,units.slice(0,2).join(' '),c.from)
        const last=find(track,units.slice(-2).join(' '),c.to)
        if(first&&last&&first.start<last.start)spans.push(first,last)
      }
    }
    const check={source:c.source.id,start:c.start,end:c.end,spoken:phrase,available:sec(c.end-c.start),matched:!!whole}
    if(spans.length){
      const first=Math.min(...spans.map(s=>s.start)),last=Math.max(...spans.map(s=>s.last))
      check.first=sec(first)
      check.last=sec(last)
      check.tail=sec(Math.max(...spans.map(s=>s.end)))
      check.minimum=sec(check.tail-first)
      if(last>c.to+.03||!c.allowPartial&&check.tail>c.to+.12||first<c.from-.16){
        throw Error(c.source.id+' 对白「'+phrase+'」实测词位 '+check.first+'–'+check.tail+
          ' 秒，原片只取 '+c.from+'–'+c.to+' 秒。重新分配切点或选择合适版本，不得截掉台词')
      }
    }
    checks.push(check)
  }
  return checks
}

// Read the encoded mix, including dialogue still attached to the picture.
// Each cue is heard independently, without the planned words or translations.
async function alignMix(ctx,file,v,plan){
  const speech=[],alignment=[],repairs=[]
  const cues=audible(v)
  if(!cues.length)return {speech,alignment,repairs}
  const items=cues.map((cue,i)=>({input:file,start:cue.start,effectiveEnd:cue.end,label:'成片混音 '+(i+1),cue}))
  for(const [{cue},words] of await hearClips(ctx,items,'成片混音听写')){
    const track=transcript(words)
    const source=transcript(cue.source?.words||[])
    const heard=words.map(t=>t.text).join('').trim()
    speech.push({start:cue.start,end:cue.end,heard,expected:cue.spoken,
      words:words.map(t=>[sec(t.time+cue.start),sec(t.end+cue.start),t.text])})
    const rows=[]
    for(const [index,c] of (plan.captions||[]).entries()){
      if(!covers(cue,c)||cues.find(d=>covers(d,c))!==cue)continue
      const phrase=c.spoken||c.text
      const hit=find(track,phrase,c.start-cue.start)
      const original=cue.source&&find(source,phrase,cue.from+(c.start-cue.start)*cue.speed)
      const at=hit?cue.start+hit.start:original&&!cue.removes?cue.start+(original.start-cue.from)/cue.speed:null
      const row={index:index+1,text:c.text,spoken:phrase,start:c.start,end:c.end,
        evidence:hit?'mix':at!==null?'source':'review',at:at===null?null:sec(at)}
      alignment.push(row)
      rows.push(row)
    }
    rows.sort((a,b)=>a.start-b.start)
    repairs.push(...timingChanges(rows,cue,ctx.fps))
  }
  return {speech,alignment,repairs}
}

function timingChanges(rows,cue,fps){
  // When either edge moves, use the same boundary for both neighbours.
  // Never extend a lone caption to the end of a long shot.
  const changes=[]
  const starts=rows.map(row=>{
    if(row.at===null||row.at<cue.start-.1||row.at>=cue.end||Math.abs(row.at-row.start)<=2/fps+.001)return row.start
    return Math.max(cue.start,sec(Math.round(row.at*fps)/fps))
  })
  for(const [i,row] of rows.entries()){
    const start=starts[i],next=rows[i+1]
    let end=row.end
    if(next&&(end>starts[i+1]||starts[i+1]!==next.start&&Math.abs(end-next.start)<.15))end=starts[i+1]
    else if(!next&&Math.abs(end-cue.end)<.15)end=cue.end
    if(end-start<.12)return []
    if(start!==row.start||end!==row.end)changes.push({index:row.index,start,end})
  }
  return changes
}
module.exports={alignMix,preflight}
