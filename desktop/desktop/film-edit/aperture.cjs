const {layoutCaptions}=require('../film-captions.mjs')
const {filmLookInsets}=require('../film-look.mjs')
const {sec}=require('./sources.cjs')

// Decoded output, not the requested crop. Test the actual ink against nearby
// pixels and exclude only the occupied caption rectangles from the matte test.
function aperture(output,film,plan,v,width,height){
  const {x,y}=filmLookInsets({frame:plan.frame},output.width,output.height)
  const mx=Math.round(x*width/output.width),my=Math.round(y*height/output.height)
  const offset=output.export_range?.start||0
  const boxes=layoutCaptions(film).filter(c=>c.layout&&c.end>offset&&c.start<offset+v.length).map(c=>{
    const b=c.layout
    const sx=width/b.width,sy=height/b.height
    return {text:c.text,role:c.role||film.subtitleTracks?.find(t=>t.id===c.trackId)?.role,start:c.start-offset,end:c.end-offset,
      x:(b.x-b.w/2)*sx,y:b.y*sy,w:b.w*sx,h:b.h*sy,count:0,low:0,absent:0}
  })
  const cuts=v.cuts.map((c,i)=>({cut:i+1,start:c.start,end:c.end,frames:0,extra:0,black:c.black}))
  let jumps=0,first
  function sample(frame,time){
    const active=boxes.filter(b=>time>=b.start-1/output.fps&&time<b.end+1/output.fps)
    const covered=(i,j)=>active.some(b=>i>=b.x-6&&i<=b.x+b.w+6&&Math.abs(j-b.y)<=b.h/2+6)
    let spill=0
    if(mx||my){
      for(let j=0;j<height;j++){
        const band=j<my-1||j>=height-my+1
        if(!band&&!mx)continue
        for(let i=0;i<width;i++){
          if(!band&&i>=mx-1&&i<width-mx+1)continue
          if(frame[j*width+i]>14&&!covered(i,j))spill++
        }
      }
      if(spill>2){jumps++;first??=sec(time)}
      const cut=cuts.find(c=>time>=c.start&&time<c.end)
      if(cut&&!cut.black){
        // Symmetric hard black rows/columns inside the aperture indicate baked-in bars.
        const lit=(vertical,n)=>{
          const limit=vertical?height:width
          let count=0
          for(let k=Math.floor(limit*.15);k<limit*.85;k++){
            if(frame[vertical?k*width+n:n*width+k]>12&&++count>=3)return true
          }
          return false
        }
        cut.frames++
        if((!lit(false,my+2)&&!lit(false,height-my-3)&&lit(false,Math.floor(height/2)))||
          (!lit(true,mx+3)&&!lit(true,width-mx-4)&&lit(true,Math.floor(width/2))))cut.extra++
      }
    }
    for(const b of active){
      if(time<b.start+.06||time>b.end-.06)continue
      const l=Math.max(0,Math.floor(b.x)),r=Math.min(width,Math.ceil(b.x+b.w))
      let bg=0,n=0,peak=0
      for(let j=Math.max(0,Math.floor(b.y-b.h/2)-2);j<=Math.min(height-1,b.y+b.h/2+2);j++){
        for(let i=l;i<r;i++){
          const value=frame[j*width+i]
          if(Math.abs(j-b.y)>b.h/2){bg+=value;n++}
          else peak=Math.max(peak,value)
        }
      }
      b.count++
      if(peak<30)b.absent++
      if(peak-bg/Math.max(1,n)<58)b.low++
    }
  }
  function result(){
    const issues=[]
    if(jumps)issues.push('遮幅越界 '+jumps+' 帧，首处 '+first+' 秒')
    const extra=cuts.filter(c=>c.frames&&c.extra>.75*c.frames).map(c=>c.cut)
    if(extra.length)issues.push('第 '+extra.join('、')+' 刀有效画面内存在对称黑边，检查缩放')
    const titles=boxes.filter(b=>b.role==='location')
    const unsteady=titles.some(b=>Math.abs(b.x-titles[0].x)>1||Math.abs(b.y-titles[0].y)>1)
    if(unsteady)issues.push('角标位置有变化')
    const low=titles.filter(b=>b.count&&b.low>b.count*.4).map(b=>b.text)
    if(low.length)issues.push('角标低对比度 '+low.join('、'))
    for(const b of boxes){
      if(b.count&&b.absent>.75*b.count)issues.push('未检测到字幕 '+b.text)
      if(my&&((b.role==='location'&&plan.titleInMatte&&b.y+b.h/2>my)||
        (b.role==='dialogue'&&plan.captionDesign==='letterbox'&&b.y-b.h/2<height-my)))issues.push('字幕超出黑边 '+b.text)
    }
    return {jumps,extra,low,unsteady,issues,topPixels:Math.round(y),sidePixels:Math.round(x),titles:titles.length}
  }
  return {sample,result}
}
module.exports={aperture}
