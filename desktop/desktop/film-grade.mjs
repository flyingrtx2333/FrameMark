// Display-referred, per-clip grade. Shared by SVG preview and FFmpeg export.
// The original-media clock keeps an analysis aligned after a split or a retime.
const clamp = (x,lo=0,hi=1) => Math.max(lo,Math.min(hi,x))
const n = (v,lo=0,hi=1,d=0) => Number.isFinite(v) ? clamp(v,lo,hi) : d
const list = (count,fn) => Array.from({length:count},(_,i)=>fn(i))
export const identityCurve = list(9,i=>i/8)
export const gradeControls = [['exposure','曝光'],['saturation','饱和度'],['shadows','暗部'],['highlights','高光']]
export const zoneControls = [['exposure','曝光'],['temperature','冷暖'],['saturation','饱和度']]
export const stocks = ['细颗粒 65mm','标准 35mm','粗颗粒 16mm']
const zone = value => Object.fromEntries(zoneControls.map(([k])=>[k,n(value?.[k],-1)]))
const local = url => typeof url==='string' && url.startsWith('/media/') && url.length<180 && !url.slice(7).includes('/') && !url.includes('\\')
export const atlasCols = count => Math.ceil(Math.sqrt(count))
export function readGrade(g) {
  if (!g || typeof g !== 'object') return null
  const output = {
    ...Object.fromEntries(gradeControls.map(([k])=>[k,n(g[k],-1)])),
    wheels:list(3,i=>list(3,j=>n(g.wheels?.[i]?.[j],-1))),
    curves:list(4,i=>identityCurve.map((v,j)=>n(g.curves?.[i]?.[j],0,1,v))),
    person:zone(g.person), background:zone(g.background),
    skin:n(g.skin), halation:n(g.halation), texture:n(g.texture), stock:Math.round(n(g.stock,0,2,1)),
    strength:n(g.strength,0,1,.65), flicker:n(g.flicker,0,1,.75),
  }
  if (g.match?.channels?.length===3) output.match = {
    name:String(g.match.name || '').slice(0,100),
    channels:list(3,i=>list(9,j=>n(g.match.channels[i]?.[j],0,1,j/8))),
  }
  const m=g.track
  if (local(m?.source) && local(m.url) && m.url.endsWith('.png') && Number.isInteger(m.count) && m.count>0 && m.count<=1440 &&
      [m.width,m.height].every(v=>Number.isInteger(v) && v>=2 && v<=192) && m.step>0 && Number.isFinite(m.step)) {
    output.track={source:m.source,url:m.url,width:m.width,height:m.height,count:m.count,start:n(m.start,0,86400),step:m.step}
  }
  const c=g.light
  if (local(c?.source) && Array.isArray(c.values) && c.values.length && c.values.length<=108001) {
    output.light={source:c.source,start:n(c.start,0,86400),values:c.values.map(v=>Math.round(n(v,-32,32)))}
  }
  return output
}
export function hasTone(g) {
  return g && (gradeControls.some(([k])=>g[k]) || (g.match && g.strength) ||
    g.wheels.some(w=>w.some(Boolean)) || g.curves.some(row=>row.some((v,i)=>v!==i/8)))
}
export const hasZone = zone => !!zone && Object.values(zone).some(Boolean)
export const needsMasks = g => !!(g?.track && (g.skin || hasZone(g.person) || hasZone(g.background)))
export const hasGrade = g => !!(g && (hasTone(g) || needsMasks(g) || g.halation || g.texture || (g.light && g.flicker)))

// Shape-preserving cubic interpolation suppresses overshoot at the ends of the
// curve and preserves flat sections. The same LUT feeds the two renderers.
export function interpolate(row,x) {
  const t=clamp(x)*(row.length-1)
  const i=Math.min(row.length-2,Math.floor(t)), f=t-i
  const slope = j => {
    if (j<=0) return row[1]-row[0]
    if (j>=row.length-1) return row.at(-1)-row.at(-2)
    const a=row[j]-row[j-1], b=row[j+1]-row[j]
    return a*b>0 ? 2*a*b/(a+b) : 0
  }
  return row[i]+(row[i+1]-row[i])*f*f*(3-2*f)+f*(1-f)*((1-f)*slope(i)-f*slope(i+1))
}
const wheelRGB = ([x,y,level]) => [x,-x*.5+y*.8660254,-x*.5-y*.8660254].map(t=>.24*t+.3*level)
export function toneTables(g) {
  const wheels = g.wheels.map(wheelRGB)
  return list(3,c=>list(33,i=>{
    let x=i/32
    if (g.match) x += (interpolate(g.match.channels[c],x)-x)*g.strength
    x=clamp(x*2**g.exposure)
    const low=(1-x)**2, mid=4*x*(1-x), high=x*x
    const tone=x+low*(wheels[0][c]+.23*g.shadows)+mid*wheels[1][c]+high*(wheels[2][c]+.23*g.highlights)
    return +clamp(interpolate(g.curves[c+1],interpolate(g.curves[0],tone))).toFixed(5)
  }))
}
export function colorMatrix({exposure=0,temperature=0,saturation=0}) {
  const luma=[.2126,.7152,.0722]
  const scales=[1+temperature*.22,1+temperature*.025,1-temperature*.24]
  return scales.map((s,i)=>luma.map((v,j)=>+(2**exposure*s*((i===j?1+saturation:0)-saturation*v)).toFixed(5)))
}
export const svgMatrix = matrix=>matrix.flatMap(row=>[...row,0,0]).concat([0,0,0,1,0]).join(' ')

// Use independent black / mid / highlight statistics, preserving the endpoints.
// Bound the transfer so underwater and sunlit samples can't clip one another.
export function matchChannels(from,to) {
  return from.map((a,c)=>{
    const b=to[c]
    const scale=clamp((b[2]-b[0])/Math.max(.08,a[2]-a[0]),.65,1.5)
    const offset=clamp(b[1]-a[1],-.24,.24)
    return list(9,i=>{
      const x=i/8, weight=Math.min(1,x*6,(1-x)*6)
      return clamp(x+weight*clamp(offset+(x-a[1])*(scale-1),-.25,.25))
    })
  })
}

// Centre a short, symmetric exposure window on each sample. Sudden sustained
// jumps are cuts, isolated bright/dark frames are flicker.
export function lightCorrections(values) {
  const cuts = new Set()
  for(let i=2;i<values.length-1;i++) {
    if (Math.abs(values[i]-values[i-1])>30 && Math.abs(values[i+1]-values[i])<14 &&
        Math.abs(values[i-2]-values[i-1])<14) cuts.add(i)
  }
  return values.map((v,i)=>{
    let sum=v*4, weight=4
    for(const d of [-1,1]) for(let j=1;j<=3;j++) {
      const index=i+d*j
      if(index<0 || index>=values.length || cuts.has(index+(d<0?1:0))) break
      sum+=values[index]*(4-j)
      weight+=4-j
    }
    return Math.round(clamp(sum/weight-v,-32,32))
  })
}
export function lightAt(g,time) {
  if(!g?.light || !g.flicker) return 0
  const i=Math.round((time-g.light.start)*30)
  return Math.round((g.light.values[i] || 0)*g.flicker)
}

// Red and green in the lossless atlas are person and skin confidence respectively.
export function maskFrame(track, pixels, time, mirrored, people, skin) {
  const {width:w,height:h,count,step,start}=track
  const t=clamp((time-start)/step,0,count-1)
  const i=Math.floor(t), mix=t-i, cols=atlasCols(count), stride=w*cols
  const offset=k=>((k%cols)*w+Math.floor(k/cols)*h*stride)*4
  const a=offset(i), b=offset(Math.min(i+1,count-1))
  for (let y=0,p=0;y<h;y++) for(let x=0;x<w;x++,p++) {
    const k=4*(y*stride+(mirrored?w-1-x:x))
    if(people) people[p]=Math.round(pixels[a+k]*(1-mix)+pixels[b+k]*mix)
    if(skin) skin[p]=Math.round(pixels[a+k+1]*(1-mix)+pixels[b+k+1]*mix)
  }
}

// Grain is a small, repeatable, animated monochrome density field. The two
// scales model fine grains and larger clumps. A soft-light blend leaves the
// endpoints of the tone scale intact.
export const grainOpacity = g => g.texture*[.32,.46,.58][g.stock]
export function grainGrid(g,width,height) {
  const scale=[2120,1440,880][g.stock]/Math.max(width,height)
  return [width,height].map(v=>Math.max(2,Math.round(v*scale/192)))
}
export function grainField(out,w,h,seconds) {
  let seed=(Math.floor(seconds*24+1e-5)+1)*173299 | 0
  const sample=()=>{
    seed^=seed<<13
    seed^=seed>>>17
    seed^=seed<<5
    return (seed>>>0)/4294967296
  }
  for(let y=0,p=0;y<h;y++) for(let x=0;x<w;x++,p++) {
    const fine=(sample()+sample()+sample()+sample()-2)*66
    const cluster=((x?out[p-1]:128)+(y?out[p-w]:128)-256)*.24
    out[p]=clamp(Math.round(128+fine+cluster),0,255)
  }
}
export const halationRadius = short => Math.max(.8,short*.009)
export const halationColor = [1,.27,.06]
export const halationGate = .66
export const halationStrength = g => g.halation*.8
