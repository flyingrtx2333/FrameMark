import * as T from 'three'

// One selected plane per shot. A second camera captures scene-linear radiance
// from the other side. Look up its image using the actual shaded normal, so
// normal maps and animated wave slopes both bend the reflection.
export function planarPreview(renderer) {
  const mirror = new T.PerspectiveCamera()
  const plane = new T.Plane()
  const corner = new T.Vector4()
  const clip = new T.Vector4()
  const frustum = new T.Frustum()
  const transform = new T.Matrix4()
  const normalMatrix = new T.Matrix3()
  const aim = new T.Vector3()
  const uniforms = {
    mirrorImage: { value: null },
    mirrorRotation: { value: new T.Matrix3() },
    mirrorProjection: { value: new T.Vector2() },
    mirrorSize: { value: 0 },
    mirrorMask: { value: false },
  }
  let target

  function attach(material, fog) {
    material.onBeforeCompile = (shader) => {
      fog(shader)
      Object.assign(shader.uniforms, uniforms)
      shader.fragmentShader =
        `
        uniform sampler2D mirrorImage;
        uniform mat3 mirrorRotation;
        uniform vec2 mirrorProjection;
        uniform float mirrorSize;
        uniform bool mirrorMask;
      ` +
        shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          `
        float reflectedFraction = 0.;
        if (mirrorSize > 0.) {
          vec3 ray = mirrorRotation * reflect(-geometryViewDir, normal);
          vec2 uv = .5 + .5 * mirrorProjection * ray.xy / max(.0001, -ray.z);
          vec2 edge = abs(uv - .5);
          float inside = 1. - smoothstep(.46, .5, max(edge.x, edge.y));
          float r = material.roughness;
          float level = log2(1. + mirrorSize * r * r * .12);
          vec3 radiance = textureLod(mirrorImage, uv, level).rgb;
          float cosine = saturate(dot(normal, geometryViewDir));
          vec3 fresnel = F_Schlick(material.specularColorBlended, material.specularF90, cosine);
          reflectedFraction = inside * step(.0001, -ray.z) * (1. - smoothstep(.35, .85, r));
          // Replace the probe term only. Preserve direct specular and emission.
          outgoingLight += reflectedFraction * (radiance * fresnel * (1. - r * r)
                                               - reflectedLight.indirectSpecular);
        }
        #include <opaque_fragment>
        #ifdef OPAQUE
          // Only the offscreen SSR pass consumes this mask. Direct canvas
          // output must stay opaque even where the mirror covers the frame.
          if (mirrorMask) gl_FragColor.a = 1. - reflectedFraction;
        #endif
      `,
        )
    }
  }

  function reset() {
    uniforms.mirrorSize.value = 0
    uniforms.mirrorImage.value = null
    uniforms.mirrorMask.value = false
  }
  function dispose() {
    reset()
    target?.dispose()
    target = undefined
  }
  function render(scene, camera, surface, width, height, quality, screenReflections) {
    reset()
    if (!surface || quality === 'draft' || !renderer.extensions.has('EXT_color_buffer_float')) {
      if (target) dispose()
      return
    }
    for (let parent = surface; parent; parent = parent.parent) if (!parent.visible) return
    surface.updateWorldMatrix(true, false)
    frustum.setFromProjectionMatrix(transform.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    if (!frustum.intersectsObject(surface)) return

    plane.normal.set(0, 1, 0).applyNormalMatrix(normalMatrix.getNormalMatrix(surface.matrixWorld))
    plane.constant = -plane.normal.dot(aim.setFromMatrixPosition(surface.matrixWorld))
    mirror.position.setFromMatrixPosition(camera.matrixWorld)
    if (plane.distanceToPoint(mirror.position) < 0) plane.negate()
    const distance = plane.distanceToPoint(mirror.position)
    if (distance <= 0.001) return
    mirror.position.addScaledVector(plane.normal, -2 * distance)
    mirror.up.setFromMatrixColumn(camera.matrixWorld, 1).normalize().reflect(plane.normal)
    mirror.lookAt(camera.getWorldDirection(aim).reflect(plane.normal).add(mirror.position))
    mirror.near = camera.near
    mirror.far = camera.far
    mirror.updateMatrixWorld()
    mirror.projectionMatrix.copy(camera.projectionMatrix)
    const m = mirror.projectionMatrix.elements
    // Overscan leaves a margin for grazing rays and filtering at the image edges.
    m[0] *= 0.9
    m[5] *= 0.9
    uniforms.mirrorProjection.value.set(m[0], m[5])
    uniforms.mirrorRotation.value.setFromMatrix4(
      transform.multiplyMatrices(mirror.matrixWorldInverse, camera.matrixWorld),
    )

    // Move the near clip plane to the surface. Geometry below a floor must
    // not block the view of the set from a virtual camera below that floor.
    plane.applyMatrix4(mirror.matrixWorldInverse)
    clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant)
    corner
      .set(Math.sign(clip.x), Math.sign(clip.y), 1, 1)
      .applyMatrix4(mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert())
    const divisor = clip.dot(corner)
    if (divisor < 1e-6) return
    clip.multiplyScalar(2 / divisor)
    m[2] = clip.x
    m[6] = clip.y
    m[10] = clip.z + 1
    m[14] = clip.w
    mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert()

    const scale = Math.min(
      renderer.getPixelRatio() * (quality === 'high' ? 1 : 0.5),
      (quality === 'high' ? 2048 : 1024) / Math.max(width, height),
    )
    target ??= new T.WebGLRenderTarget(1, 1, {
      type: T.HalfFloatType,
      generateMipmaps: true,
      minFilter: T.LinearMipmapLinearFilter,
    })
    target.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
    const previous = renderer.getRenderTarget()
    const layers = surface.layers.mask
    try {
      surface.layers.disableAll()
      renderer.setRenderTarget(target)
      renderer.clear()
      renderer.render(scene, mirror)
    } finally {
      surface.layers.mask = layers
      renderer.setRenderTarget(previous)
    }
    uniforms.mirrorSize.value = target.width
    uniforms.mirrorImage.value = target.texture
    uniforms.mirrorMask.value = screenReflections > 0
  }
  return { attach, render, reset, dispose }
}
