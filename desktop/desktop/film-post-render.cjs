const { readPost, activePost, postCurves, postBlur, bloomThreshold, bloomGain, bloomBlur, maskSize, postMattes } = require('./film-post.mjs')

// The auxiliary video is two small gray mattes stacked together. Pipe only the frames
// FFmpeg asks for, so a long export never holds a movie's worth of masks in memory.
function postRender(value,{width,height,start=0,speed=1,length,fps,input=1,bt709=false}) {
  const post = readPost(value)
  if (!activePost(post)) return { filters:[], args:[] }
  const short = Math.min(width,height)
  const filters = ['format=gbrp']
  if (post.protect) filters.push(`fps=${fps},split[untouched][toGrade];[toGrade]null`)
  const output=bt709 ? 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p' : 'format=yuv420p'
  if (post.temperature || post.contrast || post.ripples) {
    const rgb = postCurves(post).map(({lut},i) => 'rgb'[i]+'='+lut)
    filters.push('lutrgb='+rgb.join(':'))
  }
  if (post.bloom) {
    const gate = ['r','g','b'].map(c => c+"='max(0,val-"+255*bloomThreshold+")'").join(':')
    filters.push(`split[exposed][high];[high]lutrgb=${gate},gblur=sigma=${bloomBlur(short)}:steps=2[spill];[exposed][spill]blend=all_mode=screen:all_opacity=${post.bloom*bloomGain}`)
  }
  const light = post.shade || post.ripples
  const focus = post.blur || post.protect
  if (!focus && !light) return { filters:[...filters,output], args:[] }
  const size = maskSize(width,height), w = size.width, h = size.height
  const args = ['-f','rawvideo','-pixel_format','gray','-video_size',w+'x'+h*2,'-framerate',String(fps),'-i','pipe:0']
  const both = focus && light
  let graph = (post.protect ? 'null' : 'fps='+fps)+'[postBase];'
  if (both) graph += `[${input}:v]split[focusIn][lightIn];`
  const matte = (name,top) => (both ? '['+name+'In]' : '['+input+':v]') +
    `crop=${w}:${h}:0:${top},scale=${width}:${height}:flags=bilinear:in_range=full:out_range=full,format=gbrp[${name}];`
  if (focus) graph += matte('focus',0)
  if (light) graph += matte('light',h)
  if (post.protect) {
    const weight = ['r','g','b'].map(c => c+'=(255-val)*'+post.protect).join(':')
    graph += (post.blur ? '[focus]split[defocus][preserve];[preserve]' : '[focus]')+`lutrgb=${weight}[restore];`
  }
  graph += '[postBase]'
  if (post.blur) graph += `split[near][far];[far]gblur=sigma=${postBlur(post,short)}:steps=2[soft];[near][soft][${post.protect?'defocus':'focus'}]maskedmerge`
  if (post.protect) graph += (post.blur ? '[focused];[focused]' : '')+'[untouched][restore]maskedmerge'
  if (light) graph += (focus ? '[subject];[subject]' : '')+'[light]blend=all_mode=multiply'
  filters.push(graph,output)
  function* frames() {
    for (let i=0;i<Math.ceil(length*fps)+1;i++) {
      const data = Buffer.alloc(w*h*2)
      postMattes(post,w,h,start+i/fps*speed,focus ? data.subarray(0,w*h) : null,light ? data.subarray(w*h) : null)
      yield data
    }
  }
  return { args, filters, frames }
}

module.exports = { postRender }
