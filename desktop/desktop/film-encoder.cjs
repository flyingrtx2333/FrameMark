const {execFile} = require('node:child_process')
const {promisify} = require('node:util')
const exec = promisify(execFile)
const {filmTargetKbps} = require('./film-target.mjs')
const hardware = new Map()

function encoderArgs(codec, crf, {width,height,fps}) {
  if (codec === 'libx264') return ['-c:v',codec,'-preset','fast','-crf',String(crf)]
  const kbps = filmTargetKbps(width,height,fps,crf)
  return ['-c:v',codec,'-b:v',kbps+'k',...(codec==='h264_videotoolbox'?['-allow_sw','0']:[])]
}

async function hardwareEncoder(ffmpeg,format) {
  const candidates = process.platform === 'darwin' ? ['h264_videotoolbox']
    : process.platform === 'win32' ? ['h264_nvenc','h264_qsv','h264_amf'] : []
  const {width,height,fps} = format
  const key = [ffmpeg,width,height,fps].join('|')
  if (!hardware.has(key)) {
    // Being listed by FFmpeg does not guarantee that this device supports the requested size.
    const test = async () => {
      for (const codec of candidates) {
        try {
          await exec(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i',`color=s=${width}x${height}:r=${fps}`,
            '-frames:v','2',...encoderArgs(codec,20,format),'-f','null','-'],{windowsHide:true,timeout:5000})
          return codec
        } catch { /* try another installed device */ }
      }
      return null
    }
    if (hardware.size >= 32) hardware.delete(hardware.keys().next().value)
    hardware.set(key,test())
  }
  return hardware.get(key)
}

function onBattery() {
  return Boolean(process.versions.electron && require('electron').powerMonitor?.isOnBatteryPower())
}

module.exports = {encoderArgs,hardwareEncoder,onBattery}
