import { createApp } from 'vue'

import App from './App.vue'
import router from './router.js'
import './composables/previewVisibility.js'
import './theme.js'
import './styles.css'

const windowControls = navigator.windowControlsOverlay
if (windowControls) {
  const syncWindowControls = () => {
    document.documentElement.toggleAttribute('data-window-controls', windowControls.visible)
  }
  windowControls.addEventListener('geometrychange', syncWindowControls)
  syncWindowControls()
}

localStorage.setItem('athletereel_token', 'desktop-local-session')
localStorage.setItem('tenant_id', '1')
localStorage.setItem('story_session', JSON.stringify({ tenant_id:1, tenant_name:'本机创作空间', is_developer:true }))
createApp(App).use(router).mount('#app')
