const fs=require('node:fs/promises')
const path=require('node:path')
const {run,sec,local}=require('./sources.cjs')
const {jpeg,sound}=require('./media.cjs')

// Sample actual decoded frame indices. Use the same absolute clock for pictures
// and the continuous mix, with extra evidence at cuts, on faces and around FX.
function frameTimes(v,fps,first,end) {
  const times=new Set([first,end-1])
  function add(n){if(first<=n&&n<end)times.add(n)}
  function span(from,to,hz){
    const a=Math.max(first,Math.round(from*fps)),b=Math.min(end,Math.round(to*fps))
    for(let n=a;n<b;n+=Math.max(1,Math.round(fps/hz)))add(n)
  }
  span(first/fps,end/fps,4)
  for(const c of v.cuts){
    const a=Math.round(c.start*fps),b=Math.round(c.end*fps)
    for(const n of [a,a+1,Math.floor((a+b)/2),b-2,b-1])add(n)
    if(c.glitch||c.transition)span(c.end-Math.max(c.glitch||0,c.span||0,.25),c.end+.1,15)
    if(c.end-c.start<=1.2)span(c.start,c.end,12)
  }
  for(const c of v.cues){
    if(c.role==='voice')span(c.start,c.end,10)
    if(c.role==='effect')span(c.start-.1,c.start+.22,12)
  }
  return [...times].sort((a,b)=>a-b)
}

async function screen(ctx,output,v,first,end){
  const {fps}=ctx
  const times=frameTimes(v,fps,first,end)
  const file=local(ctx,output.output_url)
  const audio=await sound(ctx,file,first/fps,(end-first)/fps,'成片完整混音','mix',2)
  const panels=[audio]
  const folder=await fs.mkdtemp(path.join(ctx.temp,'screen-'))
  try{
    // Bound select expression depth even with many one-frame cuts.
    for(let i=0;i<times.length;i+=64){
      const batch=times.slice(i,i+64)
      const select=batch.map(n=>'eq(n,'+(n-batch[0])+')').join('+')
      const vf="select='"+select+"',scale=384:216:force_original_aspect_ratio=decrease,pad=384:216:(ow-iw)/2:(oh-ih)/2,tile=4x4"
      await run(ctx,['-ss',String(batch[0]/fps),'-t',String((batch.at(-1)+1-batch[0])/fps),'-i',file,'-an','-vf',vf,
        '-fps_mode','passthrough','-q:v','2','-start_number',String(1+i/16),path.join(folder,'%d.jpg')])
    }
    for(let i=0;i<times.length;i+=16){
      const group=times.slice(i,i+16)
      const data=await fs.readFile(path.join(folder,(1+i/16)+'.jpg'))
      panels.push(jpeg(data,'成片画面，逐行从左到右，时间秒 '+group.map(t=>sec(t/fps)).join('、'),group.length,'screen'))
    }
    return panels
  }finally{await fs.rm(folder,{recursive:true,force:true})}
}

module.exports={screen,frameTimes}
