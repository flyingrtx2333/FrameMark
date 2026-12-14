import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

// Keep the renderer and physics cacheable across edits to the stage UI.
// Leave optional loaders and light tables on their own dynamic import paths.
function manualChunks(id) {
  if (id.endsWith('/three/build/three.core.js')) return 'three-core'
  if (id.endsWith('/three/build/three.module.js')) return 'three-webgl'
  if (id.includes('/node_modules/cannon-es/')) return 'stage-physics'
  if (id.includes('/src/composables/studio/')) return 'studio-tools'
}

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { host: '127.0.0.1', port: 5190 },
  build: { rollupOptions: { output: { onlyExplicitManualChunks: true, manualChunks } } },
})
