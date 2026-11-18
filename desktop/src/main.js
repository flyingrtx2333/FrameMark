import { createApp } from 'vue'

import App from './App.vue'
import router from './router.js'
import { applyStoryTheme } from './theme.js'
import './styles.css'

localStorage.setItem('athletereel_token', 'desktop-local-session')
localStorage.setItem('tenant_id', '1')
localStorage.setItem('story_session', JSON.stringify({ tenant_id:1, tenant_name:'本机创作空间', is_developer:true }))
applyStoryTheme()
createApp(App).use(router).mount('#app')
