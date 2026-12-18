const {run,local,sec}=require('./sources.cjs')
const {aperture}=require('./aperture.cjs')
const {alignMix}=require('./word-sync.cjs')

async function audit(ctx,output,plan,v,film=ctx.film){
  const {fps}=ctx
  const file=local(ctx,output.output_url)
  const expected=Math.round(v.length*fps),black=Math.round(v.silence*fps)
  if(output.timeline.length!==v.cuts.length||output.timeline.some((item,i)=>Math.round(item.duration_seconds*fps)!==Math.round(v.cuts[i].duration*fps)))
    throw Error('实际导出切点与剪辑表不符')
  const width=384,height=216,size=width*height
  const check=aperture(output,film,plan,v,width,height)
  let frames=0,blank=0
  for(let i=0;i<expected;i+=500){
    const data=await run(ctx,['-ss',String(i/fps),'-i',file,'-vf','scale=384:216:flags=area','-frames:v','500','-an','-pix_fmt','gray','-f','rawvideo','-'])
    for(let k=0;k+size<=data.length;k+=size){
      const frame=data.subarray(k,k+size)
      if(frames>=expected-black){
        if(frame.some(x=>x>0))throw Error('黑场仍有画面 · 第'+frames+'帧')
        blank++
      }else check.sample(frame,frames/fps)
      frames++
    }
  }
  if(frames!==expected||blank!==black)throw Error('帧数校验失败 '+frames+'/'+expected)
  const visual=check.result()
  let peak=0,silentPeak=0,samples=0
  const samplesExpected=Math.round(v.length*48000)
  for(let start=0;start<v.length;start+=90){
    const pcm=await run(ctx,['-ss',String(start),'-i',file,'-t',String(Math.min(90,v.length-start)),'-vn','-ac','2','-ar','48000','-f','f32le','-'])
    for(let j=0;j<pcm.length;j+=8){
      const value=Math.max(Math.abs(pcm.readFloatLE(j)),Math.abs(pcm.readFloatLE(j+4)))
      peak=Math.max(peak,value)
      if(samples>=samplesExpected-Math.round(v.silence*48000))silentPeak=Math.max(silentPeak,value)
      samples++
    }
  }
  if(samples<samplesExpected-1||silentPeak!==0)throw Error('音轨长度或静音校验失败，尾音峰值 '+silentPeak)
  const timing=await alignMix(ctx,file,v,plan)
  const sync=v.cuts.filter(c=>c.linked).map(c=>({shot:c.source.id,start:sec(c.start),from:c.from,to:c.to,
    speed:sec(c.speed),removedPauses:c.removes||[]}))
  return {metrics:{frames,blank,apertureErrors:visual.jumps,visual,preflight:v.preflight,samples,peak:sec(peak),silentPeak,...timing,sync}}
}
module.exports={audit}
