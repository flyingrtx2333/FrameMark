const { layoutCaptions, captionFonts, captionArea } = require('./film-captions.mjs')

function stamp(value) {
  const cs=Math.max(0,Math.round(value*100))
  const two=n=>String(n).padStart(2,'0')
  return Math.floor(cs/360000)+':'+two(Math.floor(cs/6000)%60)+':'+two(Math.floor(cs/100)%60)+'.'+two(cs%100)
}
const round=Math.round
const faces=process.platform==='win32'?2:1
const escapes={'{':'\\{','}':'\\}','\\':'\\\u200b'}

function captionScript(film,duration,rows=layoutCaptions(film)) {
  const {width,height}=captionArea(film.ratio)
  const events=[]
  for (const cue of rows) {
    const {style:s,chars,x,y,size,delay,fade}=cue.layout
    const end=Math.min(duration,cue.end)
    const color=s.color.slice(5,7)+s.color.slice(3,5)+s.color.slice(1,3)
    const face=captionFonts[s.font][faces]
    // libass scales the CJK sans font by line height, SVG uses the em square.
    const em=s.font==='sans' && process.platform==='darwin' ? size*1.13 : size
    const alpha=round(255*(1-s.opacity)).toString(16).padStart(2,'0')
    const font=`\\fn${face}\\b${s.bold?1:0}\\fs${round(em)}`
    const tags=`${font}\\1c&H${color}&\\1a&H${alpha}&\\bord${s.outline}\\shad${s.shadowBlur?0:s.shadow}`
    for(const [i,{char,dx,dy}] of chars.entries()) {
      const start=Math.max(0,cue.start+i*delay)
      if(start>=end) break
      const px=round(x+dx),py=round(y+dy),ms=round(fade*1000)
      let animation=ms?`\\fad(${ms},${ms})`:''
      if(s.animation==='write') {
        const d=Math.ceil(size*.65)
        animation+=`\\clip(${px-d},${py-d},${px+d},${py-d})\\t(0,${ms},\\clip(${px-d},${py-d},${px+d},${py+d}))`
      }
      if(s.shadowBlur&&s.shadow){
        const shadow=`${font}\\1c&H000000&\\1a&H38&\\bord0\\shad0\\blur${s.shadowBlur}`
        events.push(`Dialogue: 0,${stamp(start)},${stamp(end)},Caption,,0,0,0,,{\\pos(${px},${py+s.shadow})${shadow}${animation}}${escapes[char] || char}`)
      }
      events.push(`Dialogue: 1,${stamp(start)},${stamp(end)},Caption,,0,0,0,,{\\pos(${px},${py})${tags}${animation}}${escapes[char] || char}`)
    }
  }
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes
WrapStyle: 2
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,Arial,48,&H00FFFFFF,&H00FFFFFF,&H350B0906,&H70000000,0,0,0,0,100,100,0,0,1,2,2,5,0,0,0,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join('\n')}
`
}
module.exports={captionScript}
