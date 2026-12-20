const {run,sec}=require('./sources.cjs')
const sampleRate=24000

// Set real RIFF lengths; audio from an ffmpeg pipe otherwise has 0xffffffff in
// both length fields. Keep the gain (including silent passages) untouched.
async function sound(ctx,file,start,length,label,kind,channels=1){
  const data=await run(ctx,['-ss',String(start),'-i',file,'-t',String(length),'-vn','-ar',String(sampleRate),
    '-ac',String(channels),'-f','s16le','-'])
  if(!data.length)throw Error(label+' 没有解码出声音')
  const header=Buffer.alloc(44)
  header.write('RIFF');header.writeUInt32LE(data.length+36,4);header.write('WAVEfmt ',8)
  header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(channels,22)
  header.writeUInt32LE(sampleRate,24);header.writeUInt32LE(sampleRate*channels*2,28)
  header.writeUInt16LE(channels*2,32);header.writeUInt16LE(16,34);header.write('data',36)
  header.writeUInt32LE(data.length,40)
  const seconds=data.length/(sampleRate*channels*2)
  if(kind==='mix'&&Math.abs(seconds-length)>.001)throw Error('成片混音解码不完整')
  return {label:label+' '+sec(start)+'–'+sec(start+seconds)+' 秒',kind,seconds,wav:Buffer.concat([header,data])}
}

async function requestMedia(ctx,stage,parts,prompt) {
  const pictures=parts.filter(p=>p.dataUrl)
  const audio=parts.filter(p=>p.wav)
  const receipt={stage,status:'sending',images:pictures.length,frames:pictures.reduce((sum,p)=>sum+p.frames,0),
    audioSeconds:sec(audio.reduce((sum,p)=>sum+p.seconds,0)),
    attachments:parts.map(({label,kind,frames,seconds})=>({label,kind,frames,seconds:seconds&&sec(seconds)}))}
  ctx.receipts.push(receipt)
  const publish=()=>ctx.update({media_inputs:ctx.receipts})
  try {
    const {content,...usage}=await ctx.ai.filmMedia(prompt,parts,ctx.signal,meta=>{
      Object.assign(receipt,meta)
      publish()
    },{stage})
    Object.assign(receipt,usage,{status:'accepted'})
    publish()
    return content
  }catch(err){
    receipt.status='failed'
    receipt.code=err.status
    publish()
    ctx.signal.throwIfAborted()
    const inputs=[pictures.length&&'图片',audio.length&&'音频'].filter(Boolean).join('和')
    const reason=[400,415,422].includes(err.status)
      ? (receipt.model||'模型')+' 拒绝了'+inputs+'请求（HTTP '+err.status+'）。请在「AI 接口」选择支持'+inputs+'与 JSON 输出的剪辑视听模型'
      : err.message
    throw Error(stage+'未完成，'+reason+'。未降级为纯文本')
  }
}

function jpeg(data,label,frames,kind){
  if(!data.length)throw Error('无法读取画面 '+label)
  return {label,kind,frames,dataUrl:'data:image/jpeg;base64,'+data.toString('base64')}
}

// Choose a fast movement from the picture itself, independently of speech or music.
async function motion(ctx,src){
  const duration=Math.min(90,src.duration)
  const strip=await run(ctx,['-i',src.file,'-t',String(duration),'-an','-vf','fps=10,scale=64:36',
    '-pix_fmt','gray','-f','rawvideo','-'])
  const size=64*36,count=Math.floor(strip.length/size)
  if(count<3)return
  let peak=-1,index=0
  for(let i=1;i<count;i++){
    let delta=0
    for(let j=i*size;j<(i+1)*size;j++)delta+=Math.abs(strip[j]-strip[j-size])
    if(delta>peak){peak=delta;index=i}
  }
  const frames=Math.min(count,9)
  const start=Math.min(count-frames,Math.max(0,index-4))/10
  const vf='fps=10,scale=288:162:force_original_aspect_ratio=decrease,pad=288:162:(ow-iw)/2:(oh-ih)/2,tile=3x3:nb_frames='+frames
  const bytes=await run(ctx,['-ss',String(start),'-i',src.file,'-an','-vf',vf,'-frames:v','1','-c:v','mjpeg','-q:v','3','-f','image2pipe','-'])
  return jpeg(bytes,src.id+' 动态 '+start+' 秒起，每帧间隔 0.1 秒，共 '+frames+' 帧',frames,'motion')
}

async function sourceParts(ctx,evidence) {
  const parts=[]
  const selected=new Map()
  for(const cue of evidence.prior?.audio||[]){
    if(cue.source)selected.set(cue.source,cue)
  }
  for(const [i,image] of evidence.images.entries()){
    const row=evidence.sources[i]
    const src=ctx.sources.get(row.id)
    parts.push({...image,frames:6,kind:'source'})
    const detail=await motion(ctx,src)
    if(detail)parts.push(detail)
    if(!src.hasAudio)continue
    const length=Math.min(src.duration,10)
    const at=selected.get(row.id)?.in??row.speech?.[0]?.[0]??row.analysis.hits[0]??0
    const start=sec(Math.min(src.duration-length,Math.max(0,at-length*.3)))
    parts.push(await sound(ctx,src.file,start,length,row.id+' 原声','original'))
  }
  // Prioritise new library music, the existing mix's sources and active assets.
  const rank=a=>a.credit?4:selected.has(a.id)?3:a.used?.length?2:1
  const assets=[...evidence.audio].sort((a,b)=>rank(b)-rank(a)||b.duration-a.duration)
  let music=0,effects=0
  for(const row of assets){
    const src=ctx.sources.get(row.id)
    const cue=selected.get(row.id)
    const score=cue?cue.role==='music':Boolean(row.credit)||row.duration>=12
    if(score?music>=4:effects>=12)continue
    if(score)music++
    else effects++
    const length=Math.min(src.duration,score?9:2.5)
    const start=sec(Math.min(src.duration-length,Math.max(0,cue?.in??row.used?.[0]?.[1]??(row.analysis?.hits[0]||0)-length*.4)))
    parts.push(await sound(ctx,src.file,start,length,row.id+(score?' 配乐候选':' 声音素材'),score?'music':'effect'))
  }
  return parts
}

module.exports={sourceParts,requestMedia,sound,jpeg}
