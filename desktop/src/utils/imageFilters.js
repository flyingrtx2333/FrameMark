// Pixel filters shared by the preview and the export worker.
const parameter=(key,label,min,max,value,step=1)=>({key,label,min,max,value,step})
const amount=(value=30,min=0,max=100)=>parameter('amount','数量',min,max,value)
const radius=(value=3)=>parameter('radius','半径',1,40,value)
const angle=()=>parameter('angle','角度',-180,180,0)
export const filterCatalog={
  调整:[
    ['brightness','亮度/对比度',[parameter('brightness','亮度',-100,100,0),parameter('contrast','对比度',-100,100,0)]],
    ['levels','色阶',[parameter('black','输入黑场',0,254,0),parameter('gamma','中间调',.1,5,1,.01),parameter('white','输入白场',1,255,255)]],
    ['curves','曲线',[parameter('shadows','阴影',0,255,64),parameter('midtones','中间调',0,255,128),parameter('highlights','高光',0,255,192)]],
    ['exposure','曝光度',[parameter('exposure','曝光度',-5,5,0,.01),parameter('offset','位移',-.5,.5,0,.01),parameter('gamma','灰度系数',.1,5,1,.01)]],
    ['hsl','色相/饱和度',[parameter('hue','色相',-180,180,0),parameter('saturation','饱和度',-100,100,0),parameter('lightness','明度',-100,100,0)]],
    ['vibrance','自然饱和度',[parameter('amount','自然饱和度',-100,100,0)]],
    ['balance','色彩平衡',[parameter('red','青色 — 红色',-100,100,0),parameter('green','洋红 — 绿色',-100,100,0),parameter('blue','黄色 — 蓝色',-100,100,0)]],
    ['photo','照片滤镜',[parameter('temperature','冷色 — 暖色',-100,100,25),amount(25)]],
    ['bw','黑白',[parameter('red','红色',0,100,30),parameter('green','绿色',0,100,59),parameter('blue','蓝色',0,100,11)]],
    ['desaturate','去色',[]],['gradientMap','渐变映射',[parameter('hue','色相',0,360,25)]],
    ['posterize','色调分离',[parameter('levels','色阶',2,32,5)]],['threshold','阈值',[parameter('level','阈值色阶',0,255,128)]],['invert','反相',[]],
    ['shadows','阴影／高光',[parameter('shadows','阴影',0,100,30),parameter('highlights','高光',0,100,0)]],
    ['selective','指定颜色调整',[parameter('hue','目标色相',0,360,0),parameter('cyan','青色',-100,100,0),parameter('magenta','洋红',-100,100,0),parameter('yellow','黄色',-100,100,0),parameter('black','黑色',-100,100,0)]],
  ],
  模糊:[['gaussian','高斯模糊',[radius()]],['box','方框模糊',[radius()]],['motion','动感模糊',[radius(10),angle()]],['radial','径向模糊',[amount(15)]],['surface','表面模糊',[radius(),parameter('threshold','阈值',1,100,25)]]],
  锐化:[['sharpen','锐化',[amount(50)]],['unsharp','USM 锐化',[amount(100,0,300),radius(),parameter('threshold','阈值',0,100,0)]]],
  杂色:[['noise','添加杂色',[amount(15)]],['median','中间值',[parameter('radius','半径',1,5,1)]],['despeckle','去斑',[]]],
  扭曲:[['pinch','挤压',[amount(30,-100,100)]],['twirl','旋转扭曲',[parameter('angle','角度',-360,360,90)]],['sphere','球面化',[amount(50,-100,100)]],['wave','波浪',[parameter('amplitude','振幅',1,100,15),parameter('wavelength','波长',5,200,50)]]],
  像素化:[['mosaic','马赛克',[parameter('size','单元格大小',2,100,12)]],['pointillize','点状化',[parameter('size','单元格大小',2,50,8)]],['crystallize','晶格化',[parameter('size','单元格大小',3,60,15)]]],
  风格化:[['edges','查找边缘',[]],['emboss','浮雕效果',[angle(),parameter('height','高度',1,10,2),amount(100,0,200)]],['solarize','曝光过度',[parameter('level','阈值',0,255,128)]],['oil','油画',[parameter('radius','半径',1,5,2),parameter('levels','色阶',2,32,12)]],['diffuse','扩散',[radius()]],['outline','描边动画',[parameter('level','边缘阈值',1,255,70),parameter('levels','色阶',2,32,6)]]],
  渲染:[['clouds','云彩',[parameter('scale','缩放',4,100,30),amount(100)]],['flare','镜头光晕',[parameter('x','水平位置',0,100,50),parameter('y','垂直位置',0,100,40),amount(70)]],['solid','纯色填充',[parameter('red','红色',0,255,255),parameter('green','绿色',0,255,255),parameter('blue','蓝色',0,255,255)]]],
  其它:[['highpass','高反差保留',[radius(5)]]],
}
export const filters=Object.values(filterCatalog).flat().map(([id,name,parameters])=>({id,name,parameters}))
export const filterDefaults=id=>Object.fromEntries((filters.find(item=>item.id===id)?.parameters || []).map(item=>[item.key,item.value]))
const clamp=(v,a=0,b=255)=>Math.min(b,Math.max(a,v))
const luma=(r,g,b)=>r*.2126+g*.7152+b*.0722
function rgbHsl(r,g,b){
  r/=255;g/=255;b/=255
  const max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min,l=(max+min)/2
  let h=0,s=0
  if(d){s=d/(1-Math.abs(2*l-1));h=max===r?((g-b)/d)%6:max===g?(b-r)/d+2:(r-g)/d+4;h=(h*60+360)%360}
  return [h,s,l]
}
function hslRgb(h,s,l){
  h=(h%360+360)%360;s=clamp(s,0,1);l=clamp(l,0,1)
  const c=(1-Math.abs(2*l-1))*s,x=c*(1-Math.abs(h/60%2-1)),m=l-c/2
  const rgb=h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x]
  return rgb.map(v=>(v+m)*255)
}
function boxBlur(input,w,h,r){
  r=Math.max(1,Math.round(r));const tmp=new Float32Array(input.length),out=new Uint8ClampedArray(input.length)
  for(let y=0;y<h;y++)for(let c=0;c<4;c++){
    let sum=0;for(let dx=-r;dx<=r;dx++)sum+=input[(y*w+clamp(dx,0,w-1))*4+c]
    for(let x=0;x<w;x++){tmp[(y*w+x)*4+c]=sum/(r*2+1);sum+=input[(y*w+clamp(x+r+1,0,w-1))*4+c]-input[(y*w+clamp(x-r,0,w-1))*4+c]}
  }
  for(let x=0;x<w;x++)for(let c=0;c<4;c++){
    let sum=0;for(let dy=-r;dy<=r;dy++)sum+=tmp[(clamp(dy,0,h-1)*w+x)*4+c]
    for(let y=0;y<h;y++){out[(y*w+x)*4+c]=sum/(r*2+1);sum+=tmp[(clamp(y+r+1,0,h-1)*w+x)*4+c]-tmp[(clamp(y-r,0,h-1)*w+x)*4+c]}
  }
  return out
}
function sample(data,w,h,x,y){
  x=clamp(x,0,w-1);y=clamp(y,0,h-1)
  const x0=Math.floor(x),y0=Math.floor(y),dx=x-x0,dy=y-y0,x1=Math.min(w-1,x0+1),y1=Math.min(h-1,y0+1)
  return [0,1,2,3].map(c=>data[(y0*w+x0)*4+c]*(1-dx)*(1-dy)+data[(y0*w+x1)*4+c]*dx*(1-dy)+data[(y1*w+x0)*4+c]*(1-dx)*dy+data[(y1*w+x1)*4+c]*dx*dy)
}
function convolve(data,w,h,kernel){
  const output=new Uint8ClampedArray(data.length)
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const at=(y*w+x)*4;output[at+3]=data[at+3]
    for(let c=0;c<3;c++){let v=0;for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++)v+=data[(clamp(y+j,0,h-1)*w+clamp(x+i,0,w-1))*4+c]*kernel[(j+1)*3+i+1];output[at+c]=v}
  }return output
}
function hash(x,y,seed=0){const value=Math.sin(x*127.1+y*311.7+seed*74.7)*43758.5453;return value-Math.floor(value)}
function smoothNoise(x,y){const ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy,u=fx*fx*(3-2*fx),v=fy*fy*(3-2*fy);return (hash(ix,iy)*(1-u)+hash(ix+1,iy)*u)*(1-v)+(hash(ix,iy+1)*(1-u)+hash(ix+1,iy+1)*u)*v}
function curve(value,p){const nodes=[[0,0],[64,p.shadows],[128,p.midtones],[192,p.highlights],[255,255]];for(let i=1;i<nodes.length;i++)if(value<=nodes[i][0]){const [a,b]=nodes[i-1],[c,d]=nodes[i];return b+(d-b)*(value-a)/(c-a)}return 255}

export function applyImageFilter(image,id,values={}){
  const p={...filterDefaults(id),...values},w=image.width,h=image.height,data=new Uint8ClampedArray(image.data),out=new Uint8ClampedArray(data)
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||data.length!==w*h*4||w*h>16777216)throw new Error('图片尺寸不正确或像素数量超过限制')
  const definition=filters.find(item=>item.id===id)
  if(!definition&&!['lut','lookup'].includes(id))throw new Error('不支持的滤镜')
  for(const item of definition?.parameters || [])if(!Number.isFinite(p[item.key])||p[item.key]<item.min||p[item.key]>item.max)throw new Error(`${item.label}超出范围`)
  if(id==='lut'&&(!Array.isArray(p.table)||!Number.isInteger(p.size)||p.size<2||p.size>64||p.table.length!==p.size**3*3||p.table.some(v=>!Number.isFinite(v))))throw new Error('LUT 预设格式不正确')
  if(id==='lookup'&&(!Array.isArray(p.channels)||!p.channels.length||p.channels.length>5||p.channels.some(channel=>!Array.isArray(channel)||channel.length!==256||channel.some(v=>!Number.isInteger(v)||v<0||v>255))))throw new Error('曲线预设格式不正确')
  if(['box','gaussian'].includes(id)){let result=data;for(let n=0;n<(id==='gaussian'?3:1);n++)result=boxBlur(result,w,h,id==='gaussian'?Math.max(1,p.radius/2):p.radius);return {data:result,width:w,height:h}}
  if(['unsharp','highpass','sharpen'].includes(id)){
    const blurred=boxBlur(data,w,h,p.radius||1),strength=(p.amount??50)/100
    for(let i=0;i<data.length;i+=4)for(let c=0;c<3;c++){const delta=data[i+c]-blurred[i+c];out[i+c]=id==='highpass'?128+delta:Math.abs(delta)<(p.threshold||0)?data[i+c]:data[i+c]+delta*strength}
    return {data:out,width:w,height:h}
  }
  if(id==='edges'||id==='outline'){
    const edge=convolve(data,w,h,[-1,-1,-1,-1,8,-1,-1,-1,-1])
    for(let i=0;i<data.length;i+=4)for(let c=0;c<3;c++)out[i+c]=id==='edges'?255-edge[i+c]:Math.max(edge[i],edge[i+1],edge[i+2])>p.level?0:Math.round(data[i+c]/255*(p.levels-1))/(p.levels-1)*255
    return {data:out,width:w,height:h}
  }
  if(['mosaic','pointillize','crystallize'].includes(id)){
    const size=Math.max(2,Math.round(p.size)),cells=[]
    for(let cy=0;cy<h;cy+=size)for(let cx=0;cx<w;cx+=size){const x=Math.min(w-1,cx+Math.floor(size*(id==='crystallize'?hash(cx,cy):.5))),y=Math.min(h-1,cy+Math.floor(size*(id==='crystallize'?hash(cx,cy,1):.5)));cells.push({x,y,color:sample(data,w,h,x,y),cx,cy})}
    const cols=Math.ceil(w/size)
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      let cell=cells[Math.floor(y/size)*cols+Math.floor(x/size)]
      if(id==='crystallize'){let distance=Infinity;for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const cx=Math.floor(x/size)+dx,cy=Math.floor(y/size)+dy;if(cx<0||cy<0||cx>=cols||cy>=Math.ceil(h/size))continue;const candidate=cells[cy*cols+cx],d=(candidate.x-x)**2+(candidate.y-y)**2;if(d<distance){cell=candidate;distance=d}}}
      const at=(y*w+x)*4;if(id==='pointillize'&&Math.hypot(x-cell.x,y-cell.y)>size*.47){out[at]=255;out[at+1]=255;out[at+2]=255}else out.set(cell.color,at)
    }return {data:out,width:w,height:h}
  }
  if(['median','despeckle','oil','surface'].includes(id)){
    const r=Math.min(5,Math.round(p.radius||1))
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const at=(y*w+x)*4,channels=[[],[],[]],bins=new Map()
      for(let dy=-r;dy<=r;dy++)for(let dx=-r;dx<=r;dx++){
        const index=(clamp(y+dy,0,h-1)*w+clamp(x+dx,0,w-1))*4
        if(id==='surface'&&Math.abs(luma(...data.slice(index,index+3))-luma(...data.slice(at,at+3)))>p.threshold)continue
        if(id==='oil'){const bin=Math.floor(luma(...data.slice(index,index+3))/256*p.levels),entry=bins.get(bin)||[0,0,0,0];entry[3]++;for(let c=0;c<3;c++)entry[c]+=data[index+c];bins.set(bin,entry)}
        else for(let c=0;c<3;c++)channels[c].push(data[index+c])
      }
      if(id==='oil'){const value=[...bins.values()].sort((a,b)=>b[3]-a[3])[0];for(let c=0;c<3;c++)out[at+c]=value[c]/value[3]}
      else for(let c=0;c<3;c++){const a=channels[c];out[at+c]=id==='surface'?a.reduce((s,v)=>s+v,0)/a.length:a.sort((a,b)=>a-b)[Math.floor(a.length/2)]}
    }return {data:out,width:w,height:h}
  }
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=(y*w+x)*4,r=data[i],g=data[i+1],b=data[i+2],lum=luma(r,g,b)
    let rgb=[r,g,b]
    if(id==='brightness'){const contrast=clamp(p.contrast,-99,99),factor=(259*(contrast*2.55+255))/(255*(259-contrast*2.55));rgb=rgb.map(v=>factor*(v-128)+128+p.brightness*2.55)}
    else if(id==='levels')rgb=rgb.map(v=>Math.pow(clamp((v-p.black)/Math.max(1,p.white-p.black),0,1),1/p.gamma)*255)
    else if(id==='curves')rgb=rgb.map(v=>curve(v,p))
    else if(id==='exposure')rgb=rgb.map(v=>255*Math.pow(Math.max(0,v/255*2**p.exposure+p.offset),1/p.gamma))
    else if(id==='hsl'){const [hue,s,l]=rgbHsl(r,g,b);rgb=hslRgb(hue+p.hue,s*(1+p.saturation/100),l+p.lightness/100)}
    else if(id==='vibrance'){const [hue,s,l]=rgbHsl(r,g,b);rgb=hslRgb(hue,s*(1+p.amount/100*(1-s)),l)}
    else if(id==='balance')rgb=[r+p.red*1.28,g+p.green*1.28,b+p.blue*1.28]
    else if(id==='photo'){const strength=p.amount/100*p.temperature/100;rgb=[r+60*strength,g+15*strength,b-60*strength]}
    else if(id==='bw'){const total=p.red+p.green+p.blue||1;rgb=rgb.map(()=> (r*p.red+g*p.green+b*p.blue)/total)}
    else if(id==='desaturate')rgb=[lum,lum,lum]
    else if(id==='gradientMap')rgb=hslRgb(p.hue,.7,lum/255)
    else if(id==='posterize')rgb=rgb.map(v=>Math.round(v/255*(p.levels-1))/(p.levels-1)*255)
    else if(id==='threshold')rgb=rgb.map(()=>lum>=p.level?255:0)
    else if(id==='invert')rgb=rgb.map(v=>255-v)
    else if(id==='shadows'){const s=(1-lum/255)**2*p.shadows/100,hi=(lum/255)**2*p.highlights/100;rgb=rgb.map(v=>v+(255-v)*s-v*hi)}
    else if(id==='selective'){const [hue,s]=rgbHsl(r,g,b),diff=Math.abs(hue-p.hue),weight=Math.max(0,1-Math.min(diff,360-diff)/60)*s;rgb=[r-(p.cyan+p.black)*2.55*weight,g-(p.magenta+p.black)*2.55*weight,b-(p.yellow+p.black)*2.55*weight]}
    else if(id==='noise'){const noise=(hash(x,y)-.5)*p.amount*2.55;rgb=rgb.map(v=>v+noise)}
    else if(id==='solarize')rgb=rgb.map(v=>v>p.level?255-v:v)
    else if(id==='solid')rgb=[p.red,p.green,p.blue]
    else if(id==='clouds'){let noise=0,weight=0;for(let o=0;o<5;o++){const a=1/(2**o);noise+=smoothNoise(x/p.scale*2**o,y/p.scale*2**o)*a;weight+=a}rgb=rgb.map(v=>v*(1-p.amount/100)+noise/weight*255*p.amount/100)}
    else if(id==='flare'){const dx=(x-w*p.x/100)/Math.max(w,h),dy=(y-h*p.y/100)/Math.max(w,h),d=Math.hypot(dx,dy),light=p.amount/100*Math.min(255,8/(d+.005));rgb=[r+light,g+light*.85,b+light*.6]}
    else if(id==='emboss'){const a=p.angle*Math.PI/180,offset=p.height||1,previous=sample(data,w,h,x+Math.cos(a)*offset,y+Math.sin(a)*offset);rgb=rgb.map((v,c)=>128+(v-previous[c])*p.amount/100)}
    else if(id==='motion'||id==='radial'){
      const sum=[0,0,0,0],steps=17,a=(p.angle||0)*Math.PI/180
      for(let n=0;n<steps;n++){const t=n/(steps-1)-.5,theta=t*(p.amount||0)/100*.4,dx=x-w/2,dy=y-h/2;const sx=id==='motion'?x+Math.cos(a)*t*p.radius*2:w/2+dx*Math.cos(theta)-dy*Math.sin(theta),sy=id==='motion'?y+Math.sin(a)*t*p.radius*2:h/2+dx*Math.sin(theta)+dy*Math.cos(theta);const pixel=sample(data,w,h,sx,sy);for(let c=0;c<4;c++)sum[c]+=pixel[c]/steps}out.set(sum,i);continue
    }else if(['pinch','twirl','sphere','wave','diffuse'].includes(id)){
      let sx=x,sy=y;const dx=x-w/2,dy=y-h/2,limit=Math.min(w,h)/2,d=Math.hypot(dx,dy)/limit
      if(id==='wave'){sx=x+Math.sin(y/p.wavelength*Math.PI*2)*p.amplitude;sy=y+Math.sin(x/p.wavelength*Math.PI*2)*p.amplitude}
      else if(id==='diffuse'){sx=x+(hash(x,y)-.5)*p.radius*2;sy=y+(hash(x,y,2)-.5)*p.radius*2}
      else if(d<1){let scale=1,a=0;if(id==='twirl')a=p.angle*Math.PI/180*(1-d)**2;else if(id==='pinch')scale=Math.pow(Math.max(.001,d),p.amount/100);else scale=1-p.amount/100*(1-Math.sqrt(Math.max(0,1-d*d)));sx=w/2+(dx*Math.cos(a)-dy*Math.sin(a))*scale;sy=h/2+(dx*Math.sin(a)+dy*Math.cos(a))*scale}
      out.set(sample(data,w,h,sx,sy),i);continue
    }else if(id==='lut'){
      const table=p.table,size=p.size
      const coords=[r,g,b].map(v=>v/255*(size-1)),lo=coords.map(Math.floor),frac=coords.map((v,c)=>v-lo[c]);rgb=[0,0,0]
      for(let z=0;z<2;z++)for(let yy=0;yy<2;yy++)for(let xx=0;xx<2;xx++){const index=((Math.min(size-1,lo[2]+z)*size+Math.min(size-1,lo[1]+yy))*size+Math.min(size-1,lo[0]+xx))*3,weight=(xx?frac[0]:1-frac[0])*(yy?frac[1]:1-frac[1])*(z?frac[2]:1-frac[2]);for(let c=0;c<3;c++)rgb[c]+=table[index+c]*255*weight}
    }else if(id==='lookup')rgb=rgb.map((v,c)=>p.channels[c+1]?p.channels[c+1][p.channels[0][v]]:p.channels[0][v])
    for(let c=0;c<3;c++)out[i+c]=rgb[c]
  }
  return {data:out,width:w,height:h}
}

export function parseFilterPreset(name,buffer){
  const bytes=buffer instanceof ArrayBuffer?new Uint8Array(buffer):buffer
  if(name.toLowerCase().endsWith('.cube')){
    const text=new TextDecoder().decode(bytes),rows=text.split(/\r?\n/).map(line=>line.replace(/#.*/,'').trim()).filter(Boolean),size=Number(rows.find(line=>line.startsWith('LUT_3D_SIZE'))?.split(/\s+/)[1])
    if(!Number.isInteger(size)||size<2||size>64)throw new Error('仅支持 2—64 阶三维 CUBE 预设')
    for(const [key,expected] of [['DOMAIN_MIN',0],['DOMAIN_MAX',1]]) {
      const domain=rows.find(line=>line.startsWith(key))?.split(/\s+/).slice(1).map(Number)
      if(domain&&(domain.length!==3||domain.some(value=>value!==expected)))throw new Error('仅支持 0—1 输入范围的 CUBE 预设')
    }
    const table=rows.filter(line=>/^[-+.\d]/.test(line)).flatMap(line=>line.split(/\s+/).map(Number))
    if(table.length!==size**3*3||table.some(v=>!Number.isFinite(v)))throw new Error('CUBE 数据不完整')
    return {id:'lut',name:name.replace(/\.cube$/i,''),parameters:{size,table}}
  }
  if(name.toLowerCase().endsWith('.acv')){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let at=0
    const read=()=>{if(at+2>view.byteLength)throw new Error('曲线文件不完整');const n=view.getUint16(at);at+=2;return n}
    const version=read(),count=read(),channels=[]
    if(![1,4].includes(version)||count<1||count>5)throw new Error('曲线格式不正确')
    for(let c=0;c<count;c++){const n=read(),points=[];if(n<2||n>256)throw new Error('曲线节点不正确');for(let i=0;i<n;i++){const output=read(),input=read();if(input>255||output>255)throw new Error('曲线节点超出范围');points.push([input,output])}points.sort((a,b)=>a[0]-b[0]);channels.push(Array.from({length:256},(_,v)=>{const end=points.findIndex(point=>point[0]>=v);if(end===0)return points[0][1];if(end<0)return points.at(-1)[1];const [x0,y0]=points[end-1],[x1,y1]=points[end];return Math.round(y0+(y1-y0)*(v-x0)/Math.max(1,x1-x0))}))}
    return {id:'lookup',name:name.replace(/\.acv$/i,''),parameters:{channels}}
  }
  const preset=JSON.parse(new TextDecoder().decode(bytes))
  if(!preset||typeof preset.parameters!=='object'||Array.isArray(preset.parameters)||!preset.parameters)throw new Error('滤镜预设格式不正确')
  applyImageFilter({width:1,height:1,data:new Uint8ClampedArray(4)},preset.id,preset.parameters)
  return {id:preset.id,name:String(preset.name||name).slice(0,100),parameters:{...filterDefaults(preset.id),...preset.parameters}}
}
