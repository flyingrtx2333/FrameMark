import * as T from 'three'

// Reconstruct view positions from the camera plate. No extra model pass
// or stored world-space normals are needed for the screen-space estimates.
const lighting = `
  varying vec2 texCoord;
  uniform sampler2D colorMap, depthMap;
  uniform highp sampler2DShadow shadowMapSun;
  uniform vec2 pixel, invClip, focal;
  uniform vec3 effects, tint, sunColor;
  uniform float extinction, distanceLimit;
  uniform int steps;
  uniform bool shadows, planar;
  uniform mat4 viewToShadow;

  float depthAt(vec2 uv) {
    return 1. / mix(invClip.x,invClip.y,texture2D(depthMap,uv).x);
  }
  vec3 positionAt(vec2 uv) {
    return vec3((uv*2.-1.)/focal,-1.)*depthAt(uv);
  }
  bool inside(vec2 uv) { return all(lessThan(abs(uv-.5),vec2(.5))); }
  vec3 edge(vec3 p, vec2 d) {
    vec3 a = positionAt(texCoord+d)-p;
    vec3 b = p-positionAt(texCoord-d);
    return abs(a.z)<abs(b.z)?a:b;
  }
  vec3 bounced(vec3 p,vec3 normal,vec3 base){
    float ao=0.;
    vec3 irradiance=vec3(0.);
    vec2 dir=vec2(1.,0.);
    float radius=clamp(-p.z*.12,.08,4.);
    for (int i=0;i<steps;i++){
      dir=mat2(-.737369,.67549,-.67549,-.737369)*dir;
      float t=(float(i)+.5)/float(steps);
      vec2 uv=texCoord+dir*focal*min(.22,radius/(-2.*p.z))*t*t;
      if (!inside(uv))continue;
      vec3 delta=positionAt(uv)-p;
      float d=length(delta);
      float projected=max(0.,dot(delta,normal)/max(d,.00001)-.08);
      float w=projected*(1.-smoothstep(.05*radius,radius,d));
      ao+=w;
      irradiance+=min(texture2D(colorMap,uv).rgb,vec3(6.))*w;
    }
    vec3 reflectedLight=irradiance*effects.x/float(steps);
    return base*(1.-clamp(ao*effects.y*3./float(steps),0.,.85)) + reflectedLight*(.2+min(vec3(1.),base));
  }
  vec3 reflected(vec3 p, vec3 normal, vec3 base){
    vec3 eye=normalize(p);
    vec3 dir=reflect(eye,normal);
    float d=max(.02,-p.z*.015);
    vec3 v=p+normal*d*.2;
    for(int i=0;i<steps*2;i++) {
      v+=dir*d;
      if(v.z>-.01)break;
      vec2 uv=.5-.5*v.xy*focal/v.z;
      if(!inside(uv))break;
      float gap=-v.z-depthAt(uv);
      if(gap>=0. && gap<max(d*1.75,-.004*v.z)){
        // Refine a depth crossing on the high preset. The geometric step
        // length alone can shift a narrow highlight by several pixels.
        if (steps > 12) {
          vec3 low=v-dir*d;
          for (int j=0;j<4;j++) {
            vec3 middle=(low+v)*.5;
            vec2 candidate=.5-.5*middle.xy*focal/middle.z;
            if (-middle.z>depthAt(candidate)) {
              v=middle;
              uv=candidate;
            } else low=middle;
          }
        }
        float fade=1.-smoothstep(.34,.5,max(abs(uv.x-.5),abs(uv.y-.5)));
        float fresnel=.1+.9*pow(clamp(1.+dot(eye,normal),0.,1.),4.);
        return mix(base,texture2D(colorMap,uv).rgb,clamp(fade*fresnel*effects.z,0.,.9));
      }
      d*=1.17;
    }
    return base;
  }
  vec3 scatterLight(vec3 p,vec3 base){
    float reach=min(distanceLimit,length(p));
    vec3 segment=normalize(p)*reach;
    float visibility=0.;
    if(shadows) {
      for(int i=0;i<steps;i++){
        vec3 q=(viewToShadow*vec4(segment*(float(i)+.5)/float(steps),1.)).xyz;
        visibility+=(inside(q.xy)&&q.z>0.&&q.z<1.) ? texture(shadowMapSun,q) : 1.;
      }
    }
    float attenuation=exp(-extinction*reach);
    return mix(tint*(.23+sunColor*visibility/float(steps)),base,attenuation);
  }
  void main(){
    vec3 p=positionAt(texCoord);
    vec4 source=texture2D(colorMap,texCoord);
    vec3 base=source.rgb;
    if (-p.z*invClip.y<.999 && any(greaterThan(effects,vec3(0.)))) {
      vec3 n=cross(edge(p,vec2(pixel.x,0.)),edge(p,vec2(0.,pixel.y)));
      n=n/max(.00000001,length(n));
      if(effects.x+effects.y>0.)base=bounced(p,n,base);
      if(effects.z>0. && (!planar || source.a>0.)) {
        vec3 reflection=reflected(p,n,base);
        base=planar ? mix(base,reflection,source.a) : reflection;
      }
    }
    if(extinction>0.)base=scatterLight(p,base);
    gl_FragColor=vec4(base,1.);
    #ifdef PRESENT
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    #endif
  }`

export function lightPass(uniforms, pass) {
  const buffer = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false })
  Object.assign(uniforms, {
    focal: { value: new T.Vector2() },
    effects: { value: new T.Vector3() },
    tint: { value: new T.Color() },
    sunColor: { value: new T.Color() },
    shadowMapSun: { value: null },
    viewToShadow: { value: new T.Matrix4() },
    extinction: { value: 0 },
    distanceLimit: { value: 0 },
    shadows: { value: false },
    planar: { value: false },
    steps: { value: 12 },
  })
  const quad = pass(lighting)
  const final = pass(lighting)
  final.material.defines.PRESENT = 1
  function render(renderer, camera, world, sun, w, h, quality, present) {
    const u = uniforms
    u.focal.value.set(camera.projectionMatrix.elements[0], camera.projectionMatrix.elements[5])
    u.effects.value.set(world.indirect || 0, world.contact || 0, world.reflections || 0)
    u.tint.value.set(world.haze || world.sky)
    u.extinction.value = world.volume || 0
    u.planar.value = !!world.mirror
    u.distanceLimit.value = world.volumeRange || 50
    u.steps.value = quality === 'high' ? 24 : 12
    const depth = sun?.shadow.map?.depthTexture
    u.shadows.value = !!depth
    u.shadowMapSun.value = depth || null
    u.sunColor.value.set(0)
    if (depth) {
      u.viewToShadow.value.multiplyMatrices(sun.shadow.matrix, camera.matrixWorld)
      u.sunColor.value.copy(sun.color).multiplyScalar(sun.intensity * 0.14)
    }
    if (present) {
      renderer.setRenderTarget(null)
      final.render(renderer)
      return
    }
    buffer.setSize(w, h)
    renderer.setRenderTarget(buffer)
    quad.render(renderer)
    return buffer.texture
  }
  return {
    render,
    dispose() {
      buffer.dispose()
      for (const item of [quad, final]) {
        item.material.dispose()
        item.dispose()
      }
    },
  }
}
