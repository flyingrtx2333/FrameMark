// FrameMark stores 48 kHz mono PCM24. The gateway accepts raw PCM16 and replies with PCM16 WAV.
function samples(wav,bytes) {
  if (wav.length<44 || wav.toString('ascii',0,4)!=='RIFF' || wav.toString('ascii',8,16)!=='WAVEfmt ' ||
      wav.readUInt32LE(16)!==16 || wav.readUInt16LE(20)!==1 || wav.readUInt16LE(22)!==1 ||
      wav.readUInt32LE(24)!==48000 || wav.readUInt16LE(34)!==bytes*8 ||
      wav.toString('ascii',36,40)!=='data') throw Error('音频格式不正确')
  const length = wav.readUInt32LE(40)
  if (length%bytes || length+44+(length%2)!==wav.length || wav.readUInt32LE(4)!==wav.length-8) {
    throw Error('音频传输不完整')
  }
  return length/bytes
}

function reference16(reference) {
  const wav = Buffer.from(reference,'base64')
  const count = samples(wav,3)
  if (count<24000 || count>720000) throw Error('参考录音需要 0.5 至 15 秒')
  const pcm = Buffer.alloc(count*2)
  for (let i=0;i<count;i++) pcm.writeInt16LE(wav.readInt16LE(45+i*3),i*2)
  return pcm.toString('base64')
}

function audio24(wav) {
  const count = samples(wav,2)
  if (count<9600 || count>4500000) throw Error('合成音频时长异常')
  const read = i=>wav.readInt16LE(44+i*2)
  let peak = 0
  for (let i=0;i<count;i++) peak = Math.max(peak,Math.abs(read(i)))
  if (!peak) throw Error('模型生成了静音')
  let first = 0, last = count-1
  while (Math.abs(read(first))<=peak*0.012) first++
  while (Math.abs(read(last))<=peak*0.012) last--
  // Preserve the original 40/80 ms margins and 5 ms edge fades.
  const start = Math.max(0,(Math.floor(first/480)-4)*480)
  const end = Math.min(count,(Math.floor(last/480)+9)*480)
  const pcm = Buffer.alloc((end-start)*3)
  for (let i=start;i<end;i++) {
    const gain = Math.min(1,(i-start)/239,(end-i-1)/239)
    pcm.writeInt16LE(Math.round(read(i)*gain),1+(i-start)*3)
  }
  return pcm
}
module.exports = {reference16,audio24}
