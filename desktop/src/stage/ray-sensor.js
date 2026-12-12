import * as T from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'

export function aperturePixels(width, optics) {
  if (!(optics?.aperture > 0 && optics.focus > 0)) return 0
  return (
    (width * optics.lens ** 2) /
    ((optics.sensor || 36) * optics.aperture * Math.max(1, 1000 * optics.focus - optics.lens))
  )
}

export function raySensor() {
  const vertexShader = 'varying vec2 coord;void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}'
  // At native delivery resolution reconstruct subpixel coverage after
  // shutter integration. A narrow tent in square-root light suppresses
  // isolated hot pixels without spreading the energy of neon lines.
  const sensor = new T.WebGLRenderTarget(1, 1, {
    type: T.HalfFloatType,
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
  })
  const uniforms = {
    exposed: { value: sensor.texture },
    depthPlate: { value: null },
    aperture: { value: new T.Vector2() },
  }
  const reconstruct = new FullScreenQuad(
    new T.ShaderMaterial({
      uniforms,
      vertexShader,
      depthTest: false,
      depthWrite: false,
      fragmentShader: `varying vec2 coord;
      uniform sampler2D exposed, depthPlate;
      uniform vec2 aperture;
      vec3 pixel(vec2 st){return sqrt(max(vec3(0.),texture2D(exposed,st).rgb));}
      void main() {
        vec2 stepUV=1./vec2(textureSize(exposed,0));
        vec3 center=pixel(coord);
        vec3 sum=center*9.;
        for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
          if (x==0 && y==0) continue;
          sum+=pixel(coord+vec2(x,y)*stepUV)*float(3-x*x-y*y);
        }
        vec3 local=sum*(1./21.);
        vec3 wide=local*2.;
        float total=2., contrast=0.;
        for(int i=0;i<12;i++) {
          float angle=float(i)*2.399963;
          vec2 off=vec2(cos(angle),sin(angle))*sqrt(4.+float(i)*2.);
          vec3 value=pixel(coord+off*stepUV);
          vec3 delta=(value-local)/(.06+local);
          float distance2=dot(delta,delta);
          contrast+=min(1.,distance2);
          float weight=exp2(-distance2*4.);
          wide+=value*weight;
          total+=weight;
        }
        // Large changes around a contour or a small light call for
        // the narrow footprint. Average wider only on smooth materials.
        float mixWeight=.74*(1.-smoothstep(.7,3.,contrast));
        vec3 light=mix(local,wide/total,mixWeight);
        vec3 linear=light*light;
        // The tracer already sampled the lens. Average only a small
        // fraction of the projected blur circle, leaving focus intact.
        if(aperture.x>0.) {
          float z=textureLod(depthPlate,coord,0.).a;
          float diameter=aperture.x*abs(1.-(z>0. ? aperture.y/z : 0.));
          float lod=clamp(log2(max(1.,diameter*.16)),0.,2.6);
          float amount=smoothstep(5.,25.,diameter);
          linear=mix(linear,textureLod(exposed,coord,lod).rgb,amount);
        }
        gl_FragColor=vec4(linear,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    }),
  )
  return {
    expose(renderer, optics, plate, camera) {
      const { width, height } = plate.image
      const previous = renderer.getRenderTarget()
      uniforms.depthPlate.value = plate
      uniforms.aperture.value.set(aperturePixels(width, camera), camera?.focus || 1)
      try {
        sensor.setSize(width, height)
        renderer.setRenderTarget(sensor)
        optics.render(renderer)
      } finally {
        renderer.setRenderTarget(previous)
      }
    },
    reconstruct,
    reset() {
      uniforms.depthPlate.value = null
    },
    release() {
      sensor.setSize(1, 1)
    },
    dispose() {
      sensor.dispose()
      reconstruct.material.dispose()
      reconstruct.dispose()
    },
  }
}
