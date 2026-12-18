// Local stereo instrument bank. The director supplies pitches, harmony, rhythm
// and cue times. Render a self-contained WAV per editable timeline region.
const { setImmediate: yieldThread } = require('node:timers/promises')
const rate = 48000
const tau = 2*Math.PI
const { sin, exp, min, max, round, sqrt } = Math
const ramp = x => x<=0 ? 0 : x>=1 ? 1 : x*x*(3-2*x)
const hz = note => 440*2**((note-69)/12)
const scales = {
  major:[0,2,4,5,7,9,11], minor:[0,2,3,5,7,8,10], harmonicMinor:[0,2,3,5,7,8,11],
  dorian:[0,2,3,5,7,9,10], pentatonic:[0,2,4,7,9],
}
function instrument(tone,x,f,drift) {
  const p=tau*f*(x+drift*.00065*sin(13*x)+.00009*sin(23*x))
  switch(tone) {
    case 'pad': return ramp(x/.32)*(.9+.1*sin(2.4*x))*
      (sin(p)+.32*sin(1.003*p)+.23*sin(.998*p)+.13*sin(2.001*p)+.06*sin(3*p))
    case 'box': return ramp(x/.006)*(
      (sin(p)+.25*sin(1.003*p))*exp(-1.84*x)+.12*sin(2.009*p)*exp(-5*x)
      +.065*sin(5.61*p)*exp(-17*x)+.16*sin(tau*330*x)*exp(-154*x))
    case 'pluck': return ramp(x/.004)*exp(-4.7*x)*(sin(p)+.46*sin(2*p)+.27*sin(3*p)+.19*sin(4*p)*exp(-9*x))
    case 'keys': return ramp(x/.009)*exp(-2*x)*(sin(p+.68*exp(-6*x)*sin(2*p))+.18*sin(2.002*p))
    case 'strings': return ramp(x/.19)*exp(-1.4*x)*(sin(p)+.53*sin(1.004*p)+.23*sin(2*p)+.17*sin(3*p))
    case 'synth': return ramp(x/.014)*exp(-3*x)*Math.tanh(1.9*sin(p+.48*sin(1.997*p)))
    default: return ramp(x/.33)*exp(-.68*x)*(sin(p)+.44*sin(1.007*p)+.23*sin(2*p))
  }
}

async function music(c, left, right, signal) {
  const scale=scales[c.scale], step=30/c.bpm, bar=c.rhythm==='waltz'?6:8
  const pitch=d=>c.key+scale[(d-1)%scale.length]+12*Math.floor((d-1)/scale.length)
  const length=c.end-c.start
  const leadShift = c.tone==='box' && c.motif.every(d=>!d || pitch(d)<=70) ? 12 : 0
  function play(at, span, midi, tone, strength, pan, release=.065) {
    const f=hz(midi), from=round(at*rate), to=min(left.length,from+round(span*rate))
    const l=strength*sqrt(1-pan), r=strength*sqrt(1+pan)
    for(let i=from;i<to;i++) {
      const x=(i-from)/rate
      const a=instrument(tone,x,f,c.detune*i/left.length)*ramp((span-x)/release)
      left[i]+=a*l
      right[i]+=a*r
    }
  }
  for(let k=0;k*step<length;k++){
    if (!(k%bar)) {
      await yieldThread()
      signal.throwIfAborted()
    }
    const pos=k%bar, count=Math.floor(k/bar), time=k*step
    const root=c.chords[count%c.chords.length]
    if (!pos) {
      // Overlap chord releases and use inversions to keep the accompaniment in one register.
      const voices=[root,root+2,root+4].map(d=>45+(pitch(d)-45)%12).sort((a,b)=>a-b)
      for(const [i,note] of voices.entries()){
        play(time+i*.018,step*bar+.48,note,'pad',.136-i*.014,(i-1)*.56,.53)
      }
      const bass=33+(pitch(root)-33)%12
      play(time,step*bar+.24,bass,'pad',.17,0,.4)
      play(time,step*4,bass,'keys',.21,0)
    }
    if(c.rhythm!=='none' && !(pos%2)) {
      if (c.rhythm==='drive' || !pos) {
        const from=round(time*rate)
        for(let i=from;i<min(left.length,from+rate*.36);i++){
          const t=(i-from)/rate
          const a=.49*exp(-13*t)*sin(tau*(51*t+1.5*(1-exp(-54*t))))*ramp(t/.003)
          left[i]+=a
          right[i]+=a
        }
      }
      if(pos) play(time,.4,pitch(root+(pos===2?2:4)),'pluck',.18,pos===2?-.22:.22)
    }
    const d=c.motif.length ? c.motif[k%c.motif.length] : 0
    if(d && c.tone!=='drone') {
      play(time+.005*(1+sin(9*k)),min(3,step*5+.42),pitch(d)+leadShift,c.tone,
        (pos ? .55 : .64)*(1+.08*sin(k*2.1)),.28*sin(d*1.2))
    }
  }
  // Cross-channel reflections and a decaying, diffuse tail.
  for(let i=0;i<left.length;i++){
    if(i>1631) left[i]+=.19*right[i-1631]
    if(i>2153) right[i]+=.17*left[i-2153]
    if(i>4571) left[i]+=.24*left[i-4571]
    if(i>5521) right[i]+=.22*right[i-5521]
  }
}

function effect(c,left,right) {
  let seed=127+round(c.start*rate)
  const noise=()=>{ seed=Math.imul(seed,1664525)+1013904223|0; return seed/2147483648 }
  let low=0,air=0
  for(let i=0;i<left.length;i++){
    const x=i/rate, t=x*c.pitch, u=i/left.length, p=tau*t, white=noise()
    low+=.032*(white-low)
    air+=(.13+.24*u)*(white-air)
    let a
    switch(c.sound) {
      case 'ping': a=(sin(p*c.hz+4*(1-exp(-55*t)))+.22*sin(p*2.007*c.hz))*exp(-4*t)*ramp(t/.005)
        +.19*sin(p*.996*c.hz)*ramp((t-.15)/.05)*exp(-2.8*t);break
      case 'static': a=white-.15*air;break
      case 'tone': a=sin(p*c.hz)+.06*sin(3*p*c.hz);break
      case 'hum': a=(sin(p*c.hz)+.38*sin(p*2*c.hz))*(.15+.85*u);break
      case 'scratch': a=(white-air)*(.65+.35*sin(146*t))*sin(Math.PI*u);break
      case 'shutter': a=(white+sin(p*2200)+.4*sin(p*345))*(
        exp(-80*t)+.8*exp(-100*Math.abs(t-.071)));break
      case 'hit': {
        const phase=tau*(49*t+2.2*(1-exp(-62*t)))
        a=Math.tanh((sin(phase)+.43*sin(2*phase)+.28*sin(3*phase)+low*3)*exp(-10*t)
          +(.62*air+.24*sin(p*1670))*exp(-34*t))
        break
      }
      case 'whoosh': a=(air+low*2+.1*sin(p*(230-143*u)))*sin(Math.PI*u)**3;break
      case 'riser': a=(air+.33*sin(p*(90+235*u*u))+.21*sin(p*(96+233*u*u)))*u**2;break
      case 'pulse': a=(sin(61*p)+.31*sin(122*p))*exp(-12*t)*ramp(x/.022);break
      case 'knock': a=(sin(p*214)+.49*sin(p*361)+air)*exp(-32*t);break
      case 'click': a=(white+sin(p*1470)+.7*sin(p*2250))*exp(-103*t);break
      case 'step': a=(low*4+sin(p*99)*.5)*exp(-21*t)+air*exp(-27*Math.abs(t-.086));break
      case 'drop': a=sin(p*(520+1970*t))*exp(-15*t);break
      case 'wind': a=(low+.065*sin(p*(118+.8*sin(6*x))))*(.75+.25*sin(3*x));break
      case 'rain': a=air+.32*white+(white>.998?1:0);break
      case 'spark': a=(sin(p*1844)+.59*sin(p*2910)+white)*exp(-22*t);break
      case 'chime': a=instrument('box',t,989,0)+.52*instrument('box',max(0,t-.082),1482,0);break
      default: throw new Error('音效类型无效')
    }
    const pan=c.sound==='whoosh' ? (u-.5)*1.4*(c.pan<0?-1:1) : c.pan
    left[i]=a*sqrt(1-pan)
    right[i]=a*sqrt(1+pan)
  }
}

function wavHeader(n) {
  const wav=Buffer.alloc(44+n*4)
  wav.write('RIFF',0); wav.writeUInt32LE(36+n*4,4); wav.write('WAVEfmt ',8)
  wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(2,22)
  wav.writeUInt32LE(rate,24); wav.writeUInt32LE(rate*4,28)
  wav.writeUInt16LE(4,32); wav.writeUInt16LE(16,34)
  wav.write('data',36); wav.writeUInt32LE(n*4,40)
  return wav
}

async function renderSound(c, {speech,subs,loud,reference}, signal) {
  const isMusic=c.role==='music', duration=c.end-c.start
  const n=round(rate*duration)
  if (n<1 || duration>161) throw new Error('配乐片段范围无效')
  const left=new Float32Array(n), right=new Float32Array(n)
  if(isMusic) await music(c,left,right,signal)
  else effect(c,left,right)
  const duck=new Float32Array(Math.ceil(duration*100)+2).fill(1)
  const attack=isMusic ? 28 : 12, release=isMusic ? 58 : 24
  for(const cue of [...speech,...subs,...loud]){
    const from=(cue.start-c.start)*100, to=(cue.end-c.start)*100
    for(let k=max(0,Math.floor(from-attack)); k<min(duck.length,to+release); k++){
      const weight=ramp((k-from+attack)/attack)*ramp((to+release-k)/release)
      duck[k]=min(duck[k],1-weight*(isMusic ? .32 : .38))
    }
  }
  let peak=0,sum=0
  for(let i=0;i<n;i++) {
    const t=i/rate
    const arc=isMusic ? 1+c.rise*(i/n-.5) : 1
    const gain=arc*ramp(t/(isMusic ? .022 : .001))*ramp((duration-t)/(isMusic?max(.014,c.fade):.012))
    left[i]*=gain
    right[i]*=gain
    peak=max(peak,Math.abs(left[i]),Math.abs(right[i]))
    sum+=left[i]**2+right[i]**2
  }
  if(!peak) throw new Error('未合成有效声音')
  const rms=sqrt(sum/(2*n))
  // Broadband air and very short, bright transients mask speech at much
  // lower peaks than a bass hit. Set their level before dialogue ducking.
  const headroom = { whoosh:10, wind:13, rain:13, spark:10, click:9, chime:9, riser:8 }
  const attenuation = isMusic ? 8.5 : headroom[c.sound] ?? 4
  const target=10**((max(-30,min(-12,reference))-attenuation)/20)
  const volume=max(.01,min(1,target/rms*peak/.88*c.level/.7))
  const wav=wavHeader(n)
  for(let i=0;i<n;i++){
    const k=i*100/rate, j=Math.floor(k)
    const gain=.88*32767/peak*(duck[j]+(duck[j+1]-duck[j])*(k-j))
    wav.writeInt16LE(round(left[i]*gain),44+4*i)
    wav.writeInt16LE(round(right[i]*gain),46+4*i)
  }
  return { wav, volume:round(volume*1000)/1000, duration:n/rate }
}

module.exports={renderSound}
