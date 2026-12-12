import * as T from 'three'

// Reuse authored particle positions and their current transform. The
// native triangle set omits points. Blend in linear HDR, depth testing
// against ray hits, so particles behind opaque surfaces stay hidden.
export function rayParticles() {
  const uniforms = {
    depthPlate: { value: null },
    radius: { value: 0 },
    alpha: { value: 0 },
    light: { value: new T.Color() },
    aperture: { value: new T.Vector2() },
  }
  const material = new T.ShaderMaterial({
    uniforms,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    vertexShader: `
      uniform float radius;
      uniform vec2 aperture;
      varying float depth, coverage;
      void main() {
        vec4 p = modelViewMatrix*vec4(position,1.);
        depth = max(.001,-p.z);
        float seed = fract(float(gl_VertexID)*.618034+.24);
        float diameter = radius*(.4+.6*seed)/depth;
        float blur = aperture.x*abs(1.-aperture.y/depth);
        gl_Position = projectionMatrix*p;
        gl_PointSize = clamp(sqrt(diameter*diameter+blur*blur),1.,64.);
        coverage = min(1.,diameter*diameter/(gl_PointSize*gl_PointSize));
      }`,
    fragmentShader: `
      uniform sampler2D depthPlate;
      uniform vec3 light;
      uniform float alpha;
      varying float depth, coverage;
      void main() {
        float limit = texelFetch(depthPlate,ivec2(gl_FragCoord.xy),0).a;
        if(limit>0. && limit<depth) discard;
        vec2 p=gl_PointCoord*2.-1.;
        gl_FragColor=vec4(light,alpha*coverage*(1.-smoothstep(.5,1.,dot(p,p))));
      }`,
  })
  const points = new T.Points(undefined, material)
  const empty = points.geometry
  points.matrixAutoUpdate = points.frustumCulled = false
  function render(renderer, plate, { records, camera, optics, shot }) {
    const w = plate.image.width
    for (const { n, o } of records.values()) {
      if (!o.isPoints || n.kind !== 'particles' || !n.opacity) continue
      let parent = o
      while (parent?.visible) parent = parent.parent
      if (parent) continue
      uniforms.depthPlate.value = plate
      uniforms.alpha.value = n.opacity
      uniforms.radius.value = n.size * w * camera.projectionMatrix.elements[0]
      uniforms.light.value.set(n.color).multiplyScalar((n.glow || 0) + shot.ambient)
      const blur =
        optics?.aperture > 0 && optics.focus > 0
          ? (w * optics.lens ** 2) /
            ((optics.sensor || 36) * optics.aperture * Math.max(1, 1000 * optics.focus - optics.lens))
          : 0
      uniforms.aperture.value.set(blur, optics?.focus || 1)
      o.updateWorldMatrix(true, false)
      points.matrix.copy(o.matrixWorld)
      points.matrixWorldNeedsUpdate = true
      points.geometry = o.geometry
      renderer.render(points, camera)
    }
    points.geometry = empty
    uniforms.depthPlate.value = null
  }
  return {
    render,
    dispose() {
      empty.dispose()
      material.dispose()
    },
  }
}
