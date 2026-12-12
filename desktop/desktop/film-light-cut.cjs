// Bridge a short broken cut with its two clean neighbours. Frame numbers are
// zero-based, the out point is exclusive. The audio clock never moves.
function readLightCut(value) {
  if (value==null) return null
  const {startFrame,endFrame}=value
  if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame) || startFrame<1 || endFrame-startFrame<2) {
    throw Object.assign(new Error('请指定蓝光转场的起止帧'),{status:422})
  }
  return {startFrame,endFrame}
}

function lightCutPlan(value, {width,height,fps,duration,transfer}) {
  const {startFrame,endFrame}=readLightCut(value)
  const count=endFrame-startFrame
  if (count>fps*.5 || endFrame>=Math.round(duration*fps)) {
    throw new Error('光掠转场需保留两侧画面，修补范围为 2 帧至半秒')
  }
  const mid=startFrame+Math.floor(count/2)
  const radius=Math.ceil(count/2)+2
  const extent=Math.min(width,height)
  const w=320, h=Math.max(2,2*Math.round(w*height/width/2))
  const envelope=n=>'max(0,1-abs(('+n+'-'+(mid-.5)+')/'+radius+'))'
  const blur=envelope('N-1')
  const color=transfer?'scale=out_color_matrix=bt709:out_range=tv,':''
  const filters=[
    'split=3[a][b][c];[a][b]freezeframes=first='+startFrame+':last='+(mid-1)+':replace='+(startFrame-1)+'[d]',
    '[d][c]freezeframes=first='+mid+':last='+(endFrame-1)+':replace='+endFrame+
    ",zoompan=z='1+.12*"+envelope('in')+"':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s="+width+'x'+height+':fps='+fps+',format=gbrp,split[sharp][defocus]',
    '[defocus]gblur=sigma='+extent*.031+":steps=2:enable='between(n,"+(mid-radius)+','+(mid+radius)+")'[soft]",
    "[sharp][soft]blend=all_expr='A+(B-A)*"+blur+"':enable='between(n,"+(mid-radius)+','+(mid+radius)+")'[frame]",
    '[1:v]scale='+width+':'+height+':flags=bilinear,format=gbrp[light]',
    '[frame][light]blend=all_mode=screen:shortest=1,'+color+'format=yuv420p',
  ]
  function* frames() {
    const dark=Buffer.alloc(w*h*3)
    for (let n=0;n<Math.ceil(duration*fps)+1;n++) {
      const t=(n-mid+.5)/radius
      if (Math.abs(t)>=1) {yield dark;continue}
      const pulse=Math.cos(t*Math.PI/2)**2
      const pixels=Buffer.alloc(w*h*3)
      for (let y=0,i=0;y<h;y++) for (let x=0;x<w;x++,i+=3) {
        const u=(x+.5)/w-.5, v=(y+.5)/h-.5
        const d=v+.54*u-.34*t-.025*Math.sin(8*u+2*t)
        const shaft=Math.exp(-((d/(.009+.027*pulse))**2))
        const halo=Math.exp(-((d/(.10+.24*pulse))**2))
        const core=Math.exp(-(((u+.62*t)/.26)**2+((v-.36*t)/.30)**2))
        const air=pulse**3
        pixels[i]=255*Math.min(1, .19*air+pulse*(.13*halo+.42*shaft+.35*core))
        pixels[i+1]=255*Math.min(1, .42*air+pulse*(.30*halo+.46*shaft+.51*core))
        pixels[i+2]=255*Math.min(1, .70*air+pulse*(.52*halo+.60*shaft+.63*core))
      }
      yield pixels
    }
  }
  return {args:['-f','rawvideo','-pixel_format','rgb24','-video_size',w+'x'+h,'-framerate',String(fps),'-i','pipe:0'],
    filters:[filters.join(';')],frames}
}

module.exports={readLightCut,lightCutPlan}
