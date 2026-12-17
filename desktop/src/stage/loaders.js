let lightsReady = false

export async function prepareAreaLights() {
  if (lightsReady) return
  const { RectAreaLightUniformsLib } = await import('three/addons/lights/RectAreaLightUniformsLib.js')
  if (!lightsReady) {
    RectAreaLightUniformsLib.init()
    lightsReady = true
  }
}

export function stageLoaders(raster, manager) {
  let model, environment
  async function modelLoader() {
    if (model) return model
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
    // Embedded images load as local blob images under the desktop content policy.
    return model ??= new GLTFLoader(manager).register((parser) => {
      parser.textureLoader = raster
      return { name: 'FrameMarkLocalImages' }
    })
  }
  return {
    loader: {
      async loadAsync(url) { return (await modelLoader()).loadAsync(url) },
      async parseAsync(buffer, path) { return (await modelLoader()).parseAsync(buffer, path) },
    },
    hdr: {
      async loadAsync(url) {
        if (environment) return environment.loadAsync(url)
        const { HDRLoader } = await import('three/addons/loaders/HDRLoader.js')
        return (environment ??= new HDRLoader()).loadAsync(url)
      },
    },
  }
}

export function disposeTree(tree) {
  tree.traverse((o) => {
    o.geometry?.dispose()
    for (const m of [o.material].flat().filter(Boolean)) {
      for (const tex of Object.values(m).filter((x) => x?.isTexture)) {
        tex.dispose()
        tex.image?.close?.()
      }
      m.dispose()
    }
    o.shadow?.dispose()
    o.skeleton?.dispose()
  })
}
