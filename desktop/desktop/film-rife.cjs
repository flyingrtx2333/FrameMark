const path = require('node:path')
const fs = require('node:fs/promises')

const fileName = index => String(index + 1).padStart(8,'0') + '.png'
const pattern = '%08d.png'

function rifeEngine() {
  const windows = process.platform === 'win32'
  const resources = __dirname.includes('app.asar') ? process.resourcesPath
    : path.resolve(__dirname, '..', '.vendor', windows ? 'win' : 'mac', process.arch)
  const root = path.join(resources, 'rife')
  return {
    executable: path.join(root, windows ? 'rife-ncnn-vulkan.exe' : 'rife-ncnn-vulkan'),
    model: path.join(root, 'rife-v4.6'),
  }
}

// scdet marks the first frame *after* a cut. Map cumulative boundaries once,
// so rounding many short shots cannot add frames or move the final edit.
function sceneSpans(metadata, sourceCount, frameCount) {
  const cuts = [0]
  for (const match of metadata.matchAll(/^frame:(\d+)/gm)) {
    const at = Number(match[1])
    if (at > cuts.at(-1) && at < sourceCount) cuts.push(at)
  }
  return cuts.map((first, i) => {
    const end = cuts[i+1] ?? sourceCount
    const offset = Math.round(first * frameCount / sourceCount)
    return { first, end, offset, count: Math.round(end * frameCount / sourceCount) - offset }
  })
}

async function interpolateClip({item, fps, directory, ffmpeg, run, progress, remote}) {
  const {input, probe, start, actualDuration, effectiveEnd, speed, length} = item
  const engine = rifeEngine()
  const duration = Math.min(actualDuration, effectiveEnd) - start
  const frames = Math.max(1, Math.round(Math.min(length, duration / speed) * fps))
  const required = probe.width * probe.height * (Math.ceil(duration * probe.fps) + frames) * 3.1
  const decode = ['-nostdin','-hide_banner','-ss',String(start),'-t',String(duration),'-i',remote ? 'input.mkv' : input,
    '-filter_complex','[0:v:0]split=2[raw][check];[check]scale=192:-2,format=yuv420p,scdet=threshold=9,metadata=mode=print:key=lavfi.scd.time:file=cuts.txt,nullsink',
    '-map','[raw]','-vsync','0','-compression_level','1','source/'+pattern]
  if (remote) {
    const {interpolateRemote} = require('./film-rife-remote.cjs')
    return interpolateRemote({remote, engine, input, directory, ffmpeg, run, progress, sceneSpans,
      plan:{decode, fps, frames, required, transfer:probe.transfer}})
  }
  try {
    await Promise.all([engine.executable, ...['bin','param'].map(ext => path.join(engine.model,'flownet.'+ext))].map(file => fs.access(file)))
  } catch {
    throw new Error('本机缺少 RIFE 补帧引擎，请重新安装帧章')
  }
  const space = await fs.statfs(directory)
  if (space.bavail * space.bsize < required + 256 * 1024 ** 2)
    throw new Error('补帧临时空间不足，需约 ' + Math.ceil(required / 1024 ** 3 + .25) + ' GB，请缩短导出范围或清理磁盘')

  for (const name of ['frames','source','result','scene']) await fs.mkdir(path.join(directory,name))
  await run(ffmpeg,decode,seconds => progress(.08 * Math.min(1,seconds/duration)),directory)
  const n = (await fs.readdir(path.join(directory,'source'))).length
  if (!n) throw new Error('补帧时未能读取视频画面')
  const spans = sceneSpans(await fs.readFile(path.join(directory,'cuts.txt'),'utf8'), n, frames)
  const file = (folder, index) => path.join(directory,folder,fileName(index))
  for (const {first,end,offset,count} of spans) {
    if (!count) continue
    if (end-first === 1 || count === 1) {
      for (let i = 0; i < count; i++) await fs.copyFile(file('source', first), file('frames', offset+i))
      continue
    }
    for (let i = first; i < end; i++) await fs.rename(file('source',i),file('scene',i-first))
    let done = 0
    // RIFE v4 in directory mode predicts fractional timesteps at i * N / count.
    // Each invocation sees only one scene, without captions, filters or overlays.
    await run(engine.executable, ['-m',engine.model,'-i','scene','-o','result','-n',String(count),
      '-f',pattern,'-j','2:1:2','-v'], null, directory, null, text => {
      done += text.match(/\.png done/g)?.length || 0
      progress(.08 + .92 * (offset + Math.min(count,done)) / frames)
    })
    if ((await fs.readdir(path.join(directory,'result'))).length !== count)
      throw new Error('RIFE 输出帧数不完整，请检查显存和磁盘空间')
    for (let i = 0; i < count; i++) await fs.rename(file('result',i),file('frames',offset+i))
    for (let i = 0; i < end-first; i++) await fs.unlink(file('scene',i))
  }
  return { sequence: path.join(directory,'frames',pattern), cuts: spans.length - 1, frames }
}


// Encode the comparison on one clock. Independent players can drop different
// frames at 2K, making motion judder look like an interpolation artifact.
async function compareFrames({run,ffmpeg,before,after,output,temporary,width,height,editFps,fps,duration,encoder=['-c:v','libx264','-preset','fast','-crf','17']}) {
  const pane = Math.min(width, width > height ? 1344 : 960)
  const h = Math.ceil(pane * height / width / 2) * 2
  const size = Math.max(16,Math.round(pane*.022))
  const font = process.platform === 'win32' ? 'Arial' : 'Helvetica'
  const track = `[Script Info]
ScriptType: v4.00+
PlayResX: ${pane * 2}
PlayResY: ${h + 2 * size}
[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: Label,${font},${size},&H00FFFFFF,&H00FFFFFF,&H0,&H0,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1
[Events]
Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
`
  const labels = [editFps+' FPS', 'RIFE  /  '+fps+' FPS'].map((text,i)=>
    `Dialogue: 0,0:00:00.00,9:00:00.00,Label,,0,0,0,,{\\pos(${(i+.5)*pane},${h+size})}${text}`)
  await fs.writeFile(path.join(temporary,'compare.ass'),track+labels.join('\n')+'\n')
  const video = `setpts=PTS-STARTPTS,scale=${pane}:${h},setsar=1,tpad=stop_mode=clone:stop_duration=0.1,fps=${fps}`
  await run(ffmpeg,['-nostdin','-i',before,'-i',after,'-filter_complex',
    `[0:v]${video}[l];[1:v]${video}[r];[l][r]hstack,pad=iw:${h+2*size}:0:0:color=0x141518,ass=compare.ass[v]`,
    '-map','[v]','-map','1:a:0','-t',String(duration),...encoder,
    '-pix_fmt','yuv420p','-c:a','copy','-movflags','+faststart',output],null,temporary)
}

module.exports = { interpolateClip, sceneSpans, compareFrames }
