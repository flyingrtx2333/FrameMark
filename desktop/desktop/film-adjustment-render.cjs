const {Readable}=require('node:stream')
const {fieldSize,textureField}=require('./film-adjustment.mjs')
const {filmLookFilters}=require('./film-look.mjs')

function feedFrames(child,streams){
  for(const [fd,frames] of [[0,streams?.base||streams],[3,streams?.layer]]){
    if(typeof frames!=='function')continue
    const pipe=child.stdio[fd],data=Readable.from(frames(),{objectMode:false})
    pipe.on('error',()=>data.destroy())
    child.once('close',()=>data.destroy())
    data.on('error',()=>child.kill())
    data.pipe(pipe)
  }
}

// Apply after trimming and transitions, before both the matte and title split.
function applyLayer(source,chain,layer,frame,first,count,{fps,width,height}){
  if(!layer)return
  const time='((n+'+first+')/'+fps+')'
  const flicker=layer.flicker*.01
  const light=flicker+'*(0.46*sin(17*'+time+')+0.31*sin(47*'+time+'+0.6)+0.23*sin(81*'+time+'+2))'
  if(layer.saturation||flicker)
    chain.push("eq=saturation="+(1+layer.saturation/100)+":brightness='"+light+"':eval=frame")
  if(layer.sharpness)chain.push('unsharp=5:5:'+(layer.sharpness/100)+':5:5:0')
  if(layer.opacity&&(layer.grain||layer.dust||layer.scratches)){
    const [w,h]=fieldSize(layer,width,height)
    const input=source.args.filter(x=>x==='-i').length
    const frames=function*(){
      for(let i=0;i<count;i++)yield textureField(layer,first+i,fps,w,h,Buffer.allocUnsafe(w*h))
    }
    source.args.push('-f','rawvideo','-pixel_format','gray','-video_size',w+'x'+h,'-framerate',String(fps),'-i',source.frames?'pipe:3':'pipe:0')
    source.frames=source.frames?{base:source.frames,layer:frames}:frames
    chain.push('format=gbrp[graded];['+input+':v]scale='+width+':'+height+':flags=bilinear:in_range=full:out_range=full,format=gbrp[emulsion];[graded][emulsion]blend=all_mode=softlight:all_opacity='+(layer.opacity/100)+':shortest=1')
  }
  chain.push('format=yuv420p',...filmLookFilters({frame},width,height))
}
module.exports={applyLayer,feedFrames}
