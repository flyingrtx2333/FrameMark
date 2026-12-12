import * as T from 'three'

// Optical depth is integrated in metres, even for non-uniformly scaled
// volumes. The unit boxes and fading, noisy envelopes follow engine.py.
const capacity = 8
export const mediaShader = `
  uniform highp sampler3D densityField;
  uniform int smokeCount, steps;
  uniform mat4 boxes[${capacity}];
  uniform vec4 ink[${capacity}];
  uniform vec3 frequency[${capacity}];
  uniform vec3 sunlight, toSun, skyLight;
  uniform vec2 atmosphere;

  float phaseHG(float cosine, float g) {
    float a = 1. + g*g - 2.*g*cosine;
    return (1.-g*g) * .07957747 / (a*sqrt(a));
  }

  float cloud(vec3 v, vec3 scale) {
    float fade = max(0., 1. - 4.*dot(v,v));
    vec3 p = (v+.5) * (scale / 32.);
    float n = .55*textureLod(densityField,p,0.).r
            + .29*textureLod(densityField,p*2.05,0.).r
            + .16*textureLod(densityField,p*4.13,0.).r;
    return clamp(fade * (.53 - n) * 5., 0., 1.);
  }

  vec3 scatterMedia(vec3 source, vec3 ray, float depth) {
    if (smokeCount == 0 && atmosphere.x <= 0.) return source;
    float reach = depth > 0. ? depth*length(ray) : 1.e7;
    ray = normalize(ray);
    float mu = dot(toSun,ray);
    float tau = 0.;
    vec3 lit = vec3(0.);
    for (int i=0; i<smokeCount; i++) {
      vec3 p = boxes[i][3].xyz;
      vec3 v = mat3(boxes[i])*ray;
      // Slab intersections in the moving volume's local space. Clip the
      // far end to the visible surface and the near end to the camera.
      vec3 inv = mix(vec3(-1.),vec3(1.),step(vec3(0.),v)) / max(abs(v),vec3(1.e-9));
      vec3 a = (-.5-p)*inv, b = (.5-p)*inv;
      vec3 nearT = min(a,b), farT = max(a,b);
      float t0 = max(0.,max(nearT.x,max(nearT.y,nearT.z)));
      float t1 = min(reach,min(farT.x,min(farT.y,farT.z)));
      if (t0 >= t1) continue;
      float amount = 1.;
      if (frequency[i].x > 0.) {
        amount = 0.;
        for (int j=0; j<steps; j++) {
          float t = mix(t0,t1,(float(j)+.5)/float(steps));
          amount += cloud(p+v*t,frequency[i]);
        }
        amount /= float(steps);
      }
      float opacity = (t1-t0)*amount*ink[i].a;
      if (opacity<.0001) continue;
      // Integrate each envelope as a homogeneous mixture. Extinction
      // toward the sun uses the distance to the illuminated box face.
      vec3 mid=p+v*((t0+t1)*.5);
      vec3 sunLocal=mat3(boxes[i])*toSun;
      vec3 toEdge=(.5-sign(sunLocal)*mid)/max(abs(sunLocal),vec3(1.e-7));
      float path=min(toEdge.x,min(toEdge.y,toEdge.z));
      float sunDensity = 1.;
      if (frequency[i].x > 0.) {
        sunDensity = 0.;
        for (int k=0;k<4;k++)
          sunDensity += .25*cloud(mid+sunLocal*(path*(float(k)+.5)*.25),frequency[i]);
      }
      float transmittance=exp(-path*ink[i].a*sunDensity);
      vec3 light = skyLight + sunlight * transmittance * phaseHG(mu,frequency[i].x > 0. ? .38 : 0.);
      lit += opacity * ink[i].rgb * light;
      tau += opacity;
    }
    if (atmosphere.x > 0.) {
      float opacity = min(reach, atmosphere.y)*atmosphere.x;
      lit += opacity * mediumTint * (skyLight + sunlight * phaseHG(mu,.32));
      tau += opacity;
    }
    return mix(source, lit/max(tau,1.e-6), 1.-exp(-tau));
  }`

function noiseTexture() {
  const data = new Uint8Array(32 ** 3)
  let seed = 12473
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    data[i] = seed >>> 24
  }
  const tex = new T.Data3DTexture(data, 32, 32, 32)
  tex.format = T.RedFormat
  tex.minFilter = tex.magFilter = T.LinearFilter
  tex.wrapS = tex.wrapT = tex.wrapR = T.RepeatWrapping
  tex.needsUpdate = true
  return tex
}

export function rayMedia() {
  const u = {
    densityField: { value: null },
    smokeCount: { value: 0 },
    boxes: { value: Array.from({ length: capacity }, () => new T.Matrix4()) },
    ink: { value: Array.from({ length: capacity }, () => new T.Vector4()) },
    frequency: { value: Array.from({ length: capacity }, () => new T.Vector3()) },
    steps: { value: 8 },
    sunlight: { value: new T.Color() },
    skyLight: { value: new T.Color() },
    toSun: { value: new T.Vector3() },
    mediumTint: { value: new T.Color() },
    atmosphere: { value: new T.Vector2() },
  }
  function prepare({ records, shot, camera, quality }) {
    const cam = camera.matrixWorld
    const color = new T.Color()
    const v = new T.Vector3()
    const frustum = new T.Frustum().setFromProjectionMatrix(
      new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    )
    let count = 0,
      brightest = 0
    u.sunlight.value.set(0)
    u.toSun.value.set(0, 1, 0)
    u.steps.value = quality === 'high' ? 20 : 12
    u.mediumTint.value.set(shot.haze || shot.sky)
    u.skyLight.value.set(shot.sky).multiplyScalar(shot.ambient)
    u.atmosphere.value.set(shot.volume || 0, shot.volumeRange || 50)
    for (const { n, o } of records.values()) {
      if (n.kind !== 'smoke' && !o.isDirectionalLight) continue
      let parent = o
      while (parent?.visible) parent = parent.parent
      if (parent) continue
      if (o.isDirectionalLight && o.intensity > brightest) {
        brightest = o.intensity
        u.sunlight.value.copy(o.color).multiplyScalar(brightest)
        o.getWorldPosition(u.toSun.value).sub(o.target.getWorldPosition(v)).normalize()
        u.toSun.value.transformDirection(camera.matrixWorldInverse)
      }
      if (n.kind !== 'smoke' || !n.opacity || count === capacity) continue
      o.updateWorldMatrix(true, false)
      if (!frustum.intersectsObject(o) || !o.matrixWorld.determinant()) continue
      u.boxes.value[count].copy(o.matrixWorld).invert().multiply(cam)
      color.set(n.color)
      u.ink.value[count].set(color.r, color.g, color.b, n.opacity)
      const scale = u.frequency.value[count++].setFromMatrixScale(o.matrixWorld)
      // Retain broad cloud banks without stretching each noise cell into
      // a strip when an artist scales a plume along one axis.
      const shortest = Math.max(1e-6, Math.min(scale.x, scale.y, scale.z))
      for (const axis of ['x', 'y', 'z'])
        scale[axis] = (n.turbulence || 0) * Math.min(5, Math.sqrt(scale[axis] / shortest))
      if (n.turbulence) u.densityField.value ??= noiseTexture()
    }
    u.smokeCount.value = count
  }
  return { uniforms: u, prepare, dispose: () => u.densityField.value?.dispose() }
}
