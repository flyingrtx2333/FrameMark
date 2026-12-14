const fs = require('node:fs/promises')
const path = require('node:path')
const {execFile} = require('node:child_process')
const {promisify} = require('node:util')
const {readGrade,needsMasks,atlasCols,hasTone,toneTables,colorMatrix,grainGrid,grainOpacity,
  halationRadius,halationColor,halationGate,halationStrength} = require('./film-grade.mjs')

async function loadGradeMask(value, filename, ffmpeg) {
  if(!value?.grade) return
  const g=readGrade(value.grade)
  const source='/media/'+path.basename(filename)
  if ((g.light && g.flicker && g.light.source!==source) || (needsMasks(g) && g.track.source!==source)) {
    throw Error('片段素材已更换，请重新分析后期或移除跟踪')
  }
  if (!needsMasks(g)) return
  const {url,count,width,height}=g.track
  const cols=atlasCols(count), w=cols*width, h=Math.ceil(count/cols)*height
  const file=path.join(path.dirname(filename),path.basename(url))
  const invalid=()=>Error('人物遮罩丢失或损坏，请重新跟踪')
  try {
    const handle=await fs.open(file,'r')
    try {
      const head=Buffer.alloc(24)
      await handle.read(head,0,24,0)
      if(head.readUInt32BE(0)!==0x89504e47 || head.readUInt32BE(16)!==w || head.readUInt32BE(20)!==h) throw invalid()
    } finally { await handle.close() }
    const {stdout}=await promisify(execFile)(ffmpeg,[
      '-loglevel','error','-nostdin','-f','image2','-pattern_type','none','-c:v','png','-i',file,
      '-frames:v','1','-f','rawvideo','-pix_fmt','rgba','-',
    ],{encoding:'buffer',maxBuffer:w*h*4+4096,windowsHide:true})
    if (stdout.length!==w*h*4) throw invalid()
    return stdout
  } catch { throw invalid() }
}
function mixer(zone) {
  const matrix=colorMatrix(zone)
  return 'colorchannelmixer='+matrix.flatMap((row,i)=>row.map((v,j)=>'rgb'[i]+'rgb'[j]+'='+v)).join(':')
}
function toneFilters(g) {
  if(!hasTone(g)) return []
  const curves=toneTables(g).map((row,c)=>'rgb'[c]+"='"+row.map((y,i)=>i/32+'/'+y).join(' ')+"'")
  const filters=['curves=interp=pchip:'+curves.join(':')]
  if(g.saturation) filters.push(mixer({saturation:g.saturation}))
  return filters
}
function halation(g,short) {
  const lut=halationColor.map((k,i)=>'rgb'[i]+"='max(0,val-"+255*halationGate+")*"+k+"'").join(':')
  return 'split[halBase][halIn];[halIn]colorchannelmixer=rr=.2126:rg=.7152:rb=.0722:gr=.2126:gg=.7152:gb=.0722:br=.2126:bg=.7152:bb=.0722,'+
    'lutrgb='+lut+',split[coreRed][diffuseRed];[diffuseRed]gblur=sigma='+halationRadius(short)+':steps=2[spillRed];[spillRed][coreRed]blend=all_mode=subtract[edgeRed];[halBase][edgeRed]blend=all_mode=screen:all_opacity='+halationStrength(g)
}
function grainTiles(g,width,height) {
  const [nx,ny]=grainGrid(g,width,height)
  const tags=(name,n)=>Array.from({length:n},(_,i)=>'['+name+i+']').join('')
  const x=tags('gx',nx),y=tags('gy',ny)
  return 'split='+nx+x+';'+x+'hstack=inputs='+nx+',split='+ny+y+';'+y+'vstack=inputs='+ny+
    ',scale='+width+':'+height+':flags=bilinear:in_range=full:out_range=full,format=gbrp'
}
module.exports={loadGradeMask,mixer,toneFilters,halation,grainTiles,grainOpacity}
