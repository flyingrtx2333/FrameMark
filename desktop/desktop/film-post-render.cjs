const { readPost, activePost, postCurves, postBlur, bloomThreshold, bloomGain, bloomBlur, maskSize, postMattes } = require('./film-post.mjs')
const { maskFrame, grainField, needsMasks, hasZone, lightAt } = require('./film-grade.mjs')
const { mixer, toneFilters, halation, grainTiles, grainOpacity } = require('./film-grade-render.cjs')

// Stack the active, low-resolution mattes into one auxiliary stream. The input
// clock follows original media seconds even after a split, trim or speed change.
function postRender(value,{width,height,start=0,speed=1,length,fps,input=1,bt709=false,atlas,mirrorX=false}) {
  const post = readPost(value)
  if (!activePost(post)) return { filters:[], args:[] }
  const g=post.grade, tracked=needsMasks(g)
  const short = Math.min(width,height)
  const output=bt709 ? 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p' : 'format=yuv420p'
  const zones=tracked && (hasZone(g.person) || hasZone(g.background))
  const skin=tracked && g.skin
  const focus=post.blur || post.protect
  const light=post.shade || post.ripples
  const correction=g?.light && g.flicker
  const names=[focus && 'focus',light && 'light',zones && 'people',skin && 'skin',correction && 'gain',g?.texture && 'grain'].filter(Boolean)
  const {width:w,height:h}=maskSize(width,height)
  const args=[]
  const filters=['format=gbrp']
  if(names.length) {
    args.push('-f','rawvideo','-pixel_format','gray','-video_size',w+'x'+h*names.length,'-framerate',String(fps),'-i','pipe:0')
    const sources=names.map(key=>'['+key+'In]')
    let graph='fps='+fps+'[postStart];'
    if(names.length>1) graph+='['+input+':v]split='+names.length+sources.join('')+';'
    for(const [i,key] of names.entries()) {
      const src=names.length>1?sources[i]:'['+input+':v]'
      const scale=key==='grain'?grainTiles(g,width,height):'scale='+width+':'+height+':flags=bilinear:in_range=full:out_range=full,format=gbrp'
      graph+=src+'crop='+w+':'+h+':0:'+i*h+','+scale+'['+key+'];'
    }
    filters.push(graph+'[postStart]null')
  }
  if(correction) filters.push('null[unstable];[unstable][gain]blend=all_mode=grainmerge')
  if(skin) filters.push('split[skinOriginal][skinInput];[skinInput]null')
  if(post.protect) filters.push('split[untouched][toGrade];[toGrade]null')
  if(post.temperature || post.contrast || post.ripples) {
    const rgb=postCurves(post).map(({lut},i) => 'rgb'[i]+'='+lut)
    filters.push('lutrgb='+rgb.join(':'))
  }
  filters.push(...toneFilters(g))
  if(zones) filters.push('split[bgIn][fgIn];[bgIn]'+mixer(g.background)+'[bg];[fgIn]'+mixer(g.person)+'[fg];[bg][fg][people]maskedmerge')
  if(skin) filters.push('null[skinAdjusted];[skinAdjusted][skinOriginal][skin]maskedmerge')
  if(post.bloom) {
    const gate=['r','g','b'].map(c => c+"='max(0,val-"+255*bloomThreshold+")'").join(':')
    filters.push('split[exposed][high];[high]lutrgb='+gate+',gblur=sigma='+bloomBlur(short)+':steps=2[spill];[exposed][spill]blend=all_mode=screen:all_opacity='+post.bloom*bloomGain)
  }
  if(g?.halation) filters.push(halation(g,short))
  if(focus) {
    let graph='null[postBase];'
    if(post.protect) {
      const weight=['r','g','b'].map(c => c+'=(255-val)*'+post.protect).join(':')
      graph+=(post.blur?'[focus]split[defocus][preserve];[preserve]':'[focus]')+'lutrgb='+weight+'[restore];'
    }
    graph+='[postBase]'
    if(post.blur) graph+='split[near][far];[far]gblur=sigma='+postBlur(post,short)+':steps=2[soft];[near][soft]['+(post.protect?'defocus':'focus')+']maskedmerge'
    if(post.protect) graph+=(post.blur?'[focused];[focused]':'')+'[untouched][restore]maskedmerge'
    filters.push(graph)
  }
  if(light) filters.push('null[lit];[lit][light]blend=all_mode=multiply')
  if(g?.texture) filters.push('null[stock];[stock][grain]blend=all_mode=softlight:all_opacity='+grainOpacity(g))
  filters.push(output)
  function* frames() {
    const size=w*h
    const track=g?.track
    const people=zones?Buffer.alloc(track.width*track.height):null
    const skinMap=skin?Buffer.alloc(track.width*track.height):null
    // Fit the original matte into the output aperture, including letterboxing.
    let indices
    if(tracked) {
      if(!atlas) throw Error('缺少人物遮罩，请重新跟踪')
      const scale=Math.min(w/track.width,h/track.height)
      indices=new Int32Array(size).fill(-1)
      for(let i=0;i<size;i++) {
        const x=Math.floor((i%w+.5-w/2)/scale+track.width/2)
        const y=Math.floor((Math.floor(i/w)+.5-h/2)/scale+track.height/2)
        if(x>=0 && x<track.width && y>=0 && y<track.height) indices[i]=y*track.width+x
      }
    }
    for(let i=0;i<Math.ceil(length*fps)+1;i++) {
      const t=start+i/fps*speed
      const data=Buffer.alloc(size*names.length)
      const masks=Object.fromEntries(names.map((k,j)=>[k,data.subarray(size*j,size*(j+1))]))
      if(focus||light) postMattes(post,w,h,t,masks.focus,masks.light)
      if(tracked) {
        maskFrame(track,atlas,t,mirrorX,people,skinMap)
        for(let j=0;j<size;j++) {
          const k=indices[j]
          if(k<0) continue
          if(zones) masks.people[j]=people[k]
          if(skin) masks.skin[j]=Math.round(skinMap[k]*g.skin)
        }
      }
      if(correction) masks.gain.fill(128+lightAt(g,t))
      if(g?.texture) grainField(masks.grain,w,h,t)
      yield data
    }
  }
  return {args,filters,frames:names.length?frames:undefined}
}
module.exports={postRender}
