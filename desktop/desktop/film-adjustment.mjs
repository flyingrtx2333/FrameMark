// One timeline clock, shared by both players and the encoder. Nothing is
// baked into source clips. Disabling the layer restores their original grade.
export const layerDefaults = { enabled:true, stock:'16mm', saturation:0, sharpness:0,
  opacity:18, grain:65, scratches:16, dust:12, flicker:0.6, replace:false }
export const layerControls = [
  ['saturation','饱和度',-100,100],['sharpness','锐化',-100,100],
  ['opacity','纹理不透明度',0,100],['grain','颗粒',0,100],['scratches','微划痕',0,100],
  ['dust','灰尘',0,100],['flicker','曝光波动',0,5,0.1],
]
const gauges = {'16mm':1080,'35mm':1560,'65mm':2160}
export function readAdjustment(raw) {
  if(!raw||typeof raw!=='object')return null
  const value={...layerDefaults,enabled:raw.enabled!==false,replace:raw.replace===true}
  if(Object.hasOwn(gauges,raw.stock))value.stock=raw.stock
  for(const [key,,min,max] of layerControls)
    if(Number.isFinite(raw[key]))value[key]=Math.max(min,Math.min(raw[key],max))
  if(Array.isArray(raw.clipIds))value.clipIds=raw.clipIds.filter(id=>typeof id==='string')
  return value
}
export function layerAt(raw,clip) {
  if(!raw||raw.enabled===false||!clip||clip.kind==='color'||(raw.clipIds&&!raw.clipIds.includes(clip.id)))return null
  return readAdjustment(raw)
}
export function underLayer(look,layer) {
  if(!layer?.replace||!look)return look
  const post=look.post
  const base={...look,grain:0}
  if(post?.grade)base.post={...post,grade:{...post.grade,texture:0,saturation:0}}
  return base
}
export function fieldSize(layer,width,height) {
  const ratio=Math.min(1,gauges[layer.stock]/Math.max(width,height))
  return [Math.max(2,Math.round(width*ratio)),Math.max(2,Math.round(height*ratio))]
}
function random(seed) {
  let n=(Math.imul(seed+1,1597334677)^0x94d049bb)>>>0
  return ()=>{ n^=n<<13; n^=n>>>17; n^=n<<5; return (n>>>0)/4294967296 }
}
export function exposureAt(layer,t) {
  return layer.flicker*.01*(.46*Math.sin(17*t)+.31*Math.sin(47*t+.6)+.23*Math.sin(81*t+2))
}
// Soft-light neutral is mid-grey. The emulsion changes on every frame;
// scratches persist for several frames and taper off along the film path.
export function textureField(layer,frame,fps,w,h,field) {
  const noise=random(frame+37),strength=layer.grain*.008
  if(!strength)field.fill(128)
  else for(let i=0;i<w*h;i++)field[i]=Math.round(127.5+(noise()+noise()-1)*155*strength)
  const time=frame/fps
  function ink(x,y,target,alpha){
    if(x<0||y<0||x>=w||y>=h)return
    const i=y*w+x
    field[i]=Math.round(field[i]+(target-field[i])*Math.min(1,alpha))
  }
  for(let lane=0;lane<3;lane++){
    const phase=time*3.7+lane*.33,roll=random(Math.floor(phase)+lane*27991+771)
    if(roll()>=layer.scratches/160)continue
    const x0=w*(.02+roll()*.96),a=h*(roll()*1.3-.25),len=h*(.16+roll()*.78)
    const target=roll()<.74?255:0,slope=(roll()-.5)*.007
    const fade=Math.sin(Math.PI*(phase%1))**.5
    for(let y=Math.max(0,Math.floor(a));y<Math.min(h,a+len);y++){
      const x=x0+slope*y+Math.sin(y*.013+time*3)*.37+.45*Math.sin(time*48)
      const alpha=fade*(.28+roll()*.72)*Math.sqrt(Math.max(0,Math.sin((y-a)*Math.PI/len)))
      ink(Math.floor(x),y,target,alpha*(1-x%1))
      ink(Math.floor(x)+1,y,target,alpha*(x%1))
    }
  }
  const dust=random(1711+frame)
  const count=Math.floor(layer.dust*.16+dust())
  for(let i=0;i<count;i++){
    const x=Math.floor(w*dust()),y=Math.floor(h*dust()),target=dust()<.58?0:255
    const r=.7+2.6*dust()**3
    for(let j=-3;j<=3;j++)for(let k=-3;k<=3;k++){
      const d=Math.hypot(j*.87,k*1.12)
      if(d<r)ink(x+j,y+k,target,(1-d/r)*(.65+dust()*.4))
    }
  }
  return field
}

export function monitorLook(look,layer,time) {
  if(!layer)return look
  return {...underLayer(look,layer),layer:{...layer,exposure:exposureAt(layer,time)}}
}
export function monitorEdges(edges,layer,time) {
  return layer&&edges?edges.map(e=>({...e,look:monitorLook(e.look,layer,time)})):edges
}
