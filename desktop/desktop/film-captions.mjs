// Both renderers use a short edge of 1080 units. Resolve positions for whole
// cues so a new line of dialogue cannot move an already-visible lyric.
import { filmTracks, trackFor, visibleCaptions } from './film-tracks.mjs'

const base = { alignLeft:false, font:'sans', size:42, spacing:1, color:'#ffffff', outline:2.6, shadow:2,
  vertical:false, x:50, y:91, animation:'none', bold:true }
export const captionPresets = {
  cinema:{ name:'电影对白', style:base },
  classical:{ name:'古风行楷', style:{ ...base, font:'xing', size:62, spacing:10, color:'#fff0ce',
    vertical:true, x:92, y:43, outline:1.4, shadow:2.5, animation:'fade', bold:true } },
  location:{ name:'场景题字', style:{ ...base, font:'xing', size:64, spacing:7, color:'#fff2d4',
    alignLeft:true, x:6, y:82, outline:1.3, shadow:3, animation:'fade' } },
  music:{ name:'现代 MV', style:{ ...base, size:52, spacing:3, y:78, animation:'letters', outline:1 } },
}
export const captionFonts = {
  xing:['行楷','Xingkai SC','STXingkai'], kai:['楷体','Kaiti SC','KaiTi'],
  song:['宋体','Songti SC','SimSun'], sans:['黑体','Hiragino Sans GB','Microsoft YaHei'],
}
const clamp = (v,min,max) => Math.min(max,Math.max(min,v))
export function captionStyle(raw = {}) {
  const s = { ...base, ...raw }
  s.opacity=Number.isFinite(raw.opacity)?clamp(raw.opacity,0,1):1
  s.shadowBlur=Number.isFinite(raw.shadowBlur)?clamp(raw.shadowBlur,0,20):0
  for (const [k,lo,hi] of [['size',18,120],['spacing',0,48],['x',0,100],['y',0,100],['outline',0,10],['shadow',0,12]]) {
    s[k] = Number.isFinite(+s[k]) ? clamp(+s[k],lo,hi) : base[k]
  }
  if (!Object.hasOwn(captionFonts,s.font)) s.font='sans'
  if (!/^#[0-9a-f]{6}$/i.test(s.color)) s.color=base.color
  if (!['none','letters','fade','write'].includes(s.animation)) s.animation='none'
  return s
}
export function captionArea(ratio) {
  const [w,h] = String(ratio || '').split(':').map(Number)
  const aspect = w>0 && h>0 ? clamp(w/h,.25,4) : 16/9
  return {width:Math.round(1080*Math.max(1,aspect)),height:Math.round(1080/Math.min(1,aspect))}
}

const splitter = new Intl.Segmenter('zh',{granularity:'grapheme'})
function layoutText(text, style, width, height) {
  const {vertical,size,spacing} = style
  const limit = vertical ? height*.72 : width*.88
  const lines = []
  for (const line of text.trim().slice(0,500).split('\n')) {
    let row = {length:0, chars:[]}
    lines.push(row)
    for (const {segment:char} of splitter.segment(line)) {
      const unit = size * (!char.trim() ? .44 : !vertical && char.codePointAt(0)<128 ? .58 : 1)
      if (row.length+unit > limit) {
        row = {length:0, chars:[]}
        lines.push(row)
      }
      if (char.trim()) row.chars.push({char,along:row.length+unit/2})
      row.length+=unit+spacing
    }
  }
  const pitch=size*1.28
  const cross=pitch*lines.length
  const longest=Math.max(...lines.map(line=>line.length-spacing))
  const scale=Math.min(1,(vertical ? width*.88 : height*.8)/cross)
  const chars=lines.flatMap((line,i)=>line.chars.map(({char,along})=>{
    const a = (along-(line.length-spacing)/2)*scale
    const b = ((i+.5)*pitch-cross/2)*scale
    return {char,dx:vertical?-b:a,dy:vertical?a:b}
  }))
  return {chars,size:size*scale,w:(vertical?cross:longest)*scale,h:(vertical?longest:cross)*scale}
}

export function layoutCaptions(film,cues=film?.subtitles || []) {
  const tracks=filmTracks(film,'subtitle')
  const visible=visibleCaptions(film,cues)
  if (!tracks.some(t=>t.style && !t.hidden)) return visible
  const {width,height}=captionArea(film.ratio)
  const placed=[]
  const rows=visible.map(cue=>({cue,track:trackFor(tracks,cue)}))
  // Horizontal dialogue has priority in the lower safe area.
  const priority = row => row.track.style?.alignLeft ? 2 : row.track.style?.vertical ? 1 : 0
  rows.sort((a,b)=>priority(a)-priority(b) || a.cue.start-b.cue.start)
  for (const {cue,track} of rows) {
    if (!cue.text?.trim() || !(cue.end>cue.start)) continue
    const style=captionStyle(track.style)
    const box=layoutText(cue.text,style,width,height)
    const {w,h,chars}=box
    const x0=style.vertical && track.flipCues?.[cue.id]===true ? 100-style.x : style.x
    const inset=style.alignLeft && !style.vertical ? w/2 : 0
    const x=clamp(width*x0/100+inset,w/2+width*.03,width*.97-w/2)
    const y=clamp(height*style.y/100,h/2+height*.04,height*.96-h/2)
    const active=placed.filter(c=>c.start<cue.end && c.end>cue.start)
    const candidates=[[x,y]]
    for (const {layout:r} of active) {
      const dx=(w+r.w)/2+12,dy=(h+r.h)/2+12
      candidates.push([x,r.y-dy],[x,r.y+dy],[r.x-dx,y],[r.x+dx,y])
    }
    const [cx,cy]=candidates.find(([a,b])=>a>=w/2+width*.02 && a<=width*.98-w/2 &&
      b>=h/2+height*.02 && b<=height*.98-h/2 &&
      active.every(({layout:r})=>Math.abs(a-r.x)>=(w+r.w)/2+10 || Math.abs(b-r.y)>=(h+r.h)/2+10)) || [x,y]
    const duration=cue.end-cue.start
    const stagger=['letters','write'].includes(style.animation)
    const delay=stagger ? Math.min(style.animation==='write' ? .14 : .085,duration*.52/Math.max(chars.length,1)) : 0
    const fade=style.animation==='none'?0:Math.min(.22,duration*.2)
    placed.push({...cue,layout:{...box,width,height,style,inset,x:cx,y:cy,delay,fade}})
  }
  return placed
}

// Only show the sample when the edited track has no text at the playhead.
export function captionPreview(film,cues,edit) {
  if(!edit) return layoutCaptions(film,cues)
  const tracks=filmTracks(film,'subtitle')
  const subtitleTracks=tracks.map(t=>t.id===edit.id ? {...t,...edit,hidden:false,style:captionStyle(edit.style)} : t)
  const items=cues.map(q=>({...q,trackId:trackFor(tracks,q).id}))
  return layoutCaptions({...film,subtitleTracks},items)
}
export function captionsAt(rows,position,edit,ratio) {
  const active=rows.filter(c=>position>=c.start && position<c.end)
  if(!edit || active.some(c=>c.trackId===edit.id)) return active
  const text=rows.find(c=>c.trackId===edit.id)?.text || edit.name
  const sample={id:'sample',trackId:edit.id,text,start:0,end:1}
  return [...active,...layoutCaptions({ratio,subtitleTracks:[{...edit,hidden:false,style:captionStyle(edit.style)}]},[sample])]
}
