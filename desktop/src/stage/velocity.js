import * as T from 'three'

// Re-evaluate both poses on the GPU. Keep one extra bone texture per rig
// and one set of face weights per mesh, never a CPU copy of deformed vertices.
const vertexShader = `
  #include <common>
  #include <morphtarget_pars_vertex>
  #include <skinning_pars_vertex>
  uniform mat4 oldClip;
  varying vec4 oldPosition;
  #ifdef USE_MORPHTARGETS
    uniform float oldBase, oldWeights[MORPHTARGETS_COUNT];
  #endif
  #ifdef USE_SKINNING
    uniform highp sampler2D oldBones;
    mat4 oldBone(float i) {
      int width=textureSize(oldBones,0).x;
      int index=int(i)*4;
      ivec2 p=ivec2(index%width,index/width);
      return mat4(texelFetch(oldBones,p,0),texelFetch(oldBones,p+ivec2(1,0),0),
                  texelFetch(oldBones,p+ivec2(2,0),0),texelFetch(oldBones,p+ivec2(3,0),0));
    }
  #endif
  void main(){
    #include <begin_vertex>
    #include <morphtarget_vertex>
    #include <skinbase_vertex>
    #include <skinning_vertex>
    gl_Position=projectionMatrix*modelViewMatrix*vec4(transformed,1.);
    vec3 earlier=position;
    #ifdef USE_MORPHTARGETS
      earlier*=oldBase;
      for(int i=0;i<MORPHTARGETS_COUNT;++i)
        if(oldWeights[i]!=0.) earlier+=getMorph(gl_VertexID,i,0).xyz*oldWeights[i];
    #endif
    vec4 p=vec4(earlier,1.);
    #ifdef USE_SKINNING
      mat4 skin=oldBone(skinIndex.x)*skinWeight.x + oldBone(skinIndex.y)*skinWeight.y
               +oldBone(skinIndex.z)*skinWeight.z + oldBone(skinIndex.w)*skinWeight.w;
      p=skin*bindMatrix*p;
    #endif
    oldPosition=oldClip*p;
  }`

const fragmentShader = `
  uniform vec2 invSize, origin;
  varying vec4 oldPosition;
  void main(){
    vec2 prev=.5+.5*oldPosition.xy/max(oldPosition.w,.0001);
    gl_FragColor=vec4(prev-(gl_FragCoord.xy+origin)*invSize,oldPosition.w,1./gl_FragCoord.w);
  }`

export function objectVelocity(renderer) {
  const scene = new T.Scene()
  scene.matrixWorldAutoUpdate = false
  const actors = new Map(),
    rigs = new Map()
  const invSize = new T.Vector2(),
    color = new T.Color(),
    origin = new T.Vector2(),
    rect = new T.Vector4()
  const bounds = new T.Box3(),
    local = new T.Box3(),
    toView = new T.Matrix4()
  const target = new T.WebGLRenderTarget(1, 1, {
    type: T.HalfFloatType,
    minFilter: T.NearestFilter,
    magFilter: T.NearestFilter,
  })
  function track(roots) {
    const next = new Set()
    const skeletons = new Set()
    for (const root of roots)
      root.traverse((o) => {
        if (
          !o.isMesh ||
          o.isBatchedMesh ||
          o.isInstancedMesh ||
          !o.material?.isMeshStandardMaterial ||
          o.material.transparent
        )
          return
        next.add(o)
        if (o.isSkinnedMesh) skeletons.add(o.skeleton)
      })
    for (const [source, mesh] of actors)
      if (!next.has(source)) {
        scene.remove(mesh)
        mesh.material.dispose()
        actors.delete(source)
      }
    for (const [rig, texture] of rigs)
      if (!skeletons.has(rig)) {
        texture.dispose()
        rigs.delete(rig)
      }
    for (const source of next) {
      if (actors.has(source)) continue
      const rig = source.skeleton
      if (rig && !rigs.has(rig)) {
        if (!rig.boneTexture) rig.computeBoneTexture()
        const { width, height, data } = rig.boneTexture.image
        rigs.set(rig, new T.DataTexture(new Float32Array(data.length), width, height, T.RGBAFormat, T.FloatType))
      }
      const mat = new T.ShaderMaterial({
        uniforms: {
          oldClip: { value: new T.Matrix4() },
          oldBones: { value: rigs.get(rig) || null },
          oldWeights: { value: new Float32Array(source.morphTargetInfluences?.length || 0) },
          oldBase: { value: 1 },
          invSize: { value: invSize },
          origin: { value: origin },
        },
        vertexShader,
        fragmentShader,
        side: source.material.side,
      })
      const mesh = rig ? new T.SkinnedMesh(source.geometry, mat) : new T.Mesh(source.geometry, mat)
      if (rig) {
        mesh.skeleton = rig
        mesh.bindMatrix = source.bindMatrix
        mesh.bindMatrixInverse = source.bindMatrixInverse
      }
      mesh.morphTargetInfluences = source.morphTargetInfluences
      mesh.frustumCulled = !(rig || source.morphTargetInfluences)
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false
      actors.set(source, mesh)
      scene.add(mesh)
    }
    if (!actors.size) clear()
  }
  // Keep exact full-resolution pixel centres but store just the active area.
  // Deformed bounds and near-plane intersections use the full camera.
  function fit(camera, w, h) {
    bounds.makeEmpty()
    let full = false
    for (const [source, mesh] of actors) {
      mesh.geometry = source.geometry
      mesh.matrixWorld.copy(source.matrixWorld)
      mesh.visible = true
      for (let p = source; p; p = p.parent)
        if (!p.visible) {
          mesh.visible = false
          break
        }
      if (!mesh.visible || full) continue
      if (!mesh.frustumCulled) {
        full = true
        continue
      }
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
      toView.multiplyMatrices(camera.matrixWorldInverse, source.matrixWorld)
      local.copy(mesh.geometry.boundingBox).applyMatrix4(toView)
      if (local.min.z >= -camera.near) continue
      if (local.max.z >= -camera.near) {
        full = true
        continue
      }
      bounds.union(local.applyMatrix4(camera.projectionMatrix))
    }
    if (full) {
      bounds.min.set(-1, -1, -1)
      bounds.max.set(1, 1, 1)
    }
    const x = Math.max(0, Math.floor((bounds.min.x + 1) * w * 0.5) - 2)
    const y = Math.max(0, Math.floor((bounds.min.y + 1) * h * 0.5) - 2)
    const right = Math.min(w, Math.ceil((bounds.max.x + 1) * w * 0.5) + 2)
    const top = Math.min(h, Math.ceil((bounds.max.y + 1) * h * 0.5) + 2)
    if (right <= x || top <= y) return false
    const width = Math.min(w, Math.max(target.width, Math.ceil((right - x) / 128) * 128))
    const height = Math.min(h, Math.max(target.height, Math.ceil((top - y) / 128) * 128))
    target.setSize(width, height)
    target.viewport.set(-x, -y, w, h)
    origin.set(x, y)
    rect.set(w / width, h / height, -x / width, -y / height)
    return true
  }
  function render(camera, w, h, history) {
    if (!actors.size) return null
    const draw = history && fit(camera, w, h)
    if (draw) {
      invSize.set(1 / w, 1 / h)
      const previous = renderer.getRenderTarget(),
        alpha = renderer.getClearAlpha()
      renderer.getClearColor(color)
      try {
        renderer.setRenderTarget(target)
        renderer.setClearColor(0, 0)
        renderer.clear()
        renderer.render(scene, camera)
      } finally {
        renderer.setClearColor(color, alpha)
        renderer.setRenderTarget(previous)
      }
    }
    for (const [rig, texture] of rigs) {
      texture.image.data.set(rig.boneMatrices)
      texture.needsUpdate = true
    }
    for (const [source, mesh] of actors) {
      const u = mesh.material.uniforms
      u.oldClip.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(source.matrixWorld)
      if (source.isSkinnedMesh) u.oldClip.value.multiply(source.bindMatrixInverse)
      if (source.morphTargetInfluences) {
        u.oldWeights.value.set(source.morphTargetInfluences)
        if (!source.geometry.morphTargetsRelative)
          u.oldBase.value = 1 - source.morphTargetInfluences.reduce((a, b) => a + b, 0)
      }
    }
    return draw ? target : null
  }
  function clear() {
    target.setSize(1, 1)
  }
  return {
    track,
    render,
    rect,
    clear,
    dispose() {
      track([])
      target.dispose()
    },
  }
}
