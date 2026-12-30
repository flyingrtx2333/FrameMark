<script setup>
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { creatorSections } from '@/components/creatorSections.js'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import WorkbenchOverlay from '@/components/WorkbenchOverlay.vue'
import StorageCenter from '@/components/StorageCenter.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import WorkbenchIcon from '@/components/WorkbenchIcon.vue'
import { storyApi, saveStoryCreatorProfile } from '@/api/story.js'
const route=useRoute(),profile=ref({}),info=ref({}),loading=ref(true),busy=ref(false),error=ref(''),notice=ref(''),confirm=ref(''),restoreFile=ref(null),backup=ref(null)
const GenerationHistory = defineAsyncComponent(() => import('./GenerationHistoryView.vue'))
const AiUsage = defineAsyncComponent(() => import('@/components/AiUsageView.vue'))
const LocalOverview = defineAsyncComponent(() => import('@/components/LocalOverviewView.vue'))
const AiSettings = defineAsyncComponent(() => import('@/components/AiSettingsDialog.vue'))
const section = computed(() => creatorSections.find(item => item.id === route.query.section) || creatorSections[0])
async function request(path,options={}){const response=await fetch('/api/local/'+path,{...options,headers:{'Content-Type':'application/json'}});const data=await response.json();if(!response.ok)throw new Error(data.detail||'操作失败');return data}
async function run(action){busy.value=true;error.value='';notice.value='';try{await action()}catch(reason){error.value=reason.message}finally{busy.value=false}}
async function load(){[profile.value,info.value]=await Promise.all([storyApi.profile(),request('info')])}
const storageRevision = ref(0)
async function saveProfile(){await run(async()=>{profile.value=await storyApi.updateProfile({nickname:profile.value.nickname});saveStoryCreatorProfile(profile.value);notice.value='已保存'})}
function exportBackup(){
  const link=document.createElement('a')
  link.href='/api/local/backup?format=archive'
  link.download='帧章备份-'+new Date().toISOString().slice(0,10)+'.framemark'
  link.click()
}
async function chooseBackup(event){await run(async()=>{const file=event.target.files[0];if(!file)return;if(file.name.endsWith('.framemark')){backup.value=file;confirm.value='restore';return}if(file.size>512*1024*1024)throw new Error('备份不能超过 512MB');backup.value=JSON.parse(await file.text());if(backup.value.format!=='framemark-desktop')throw new Error('不是有效的帧章备份');confirm.value='restore'});event.target.value=''}
async function restore(){confirm.value='';await run(async()=>{const result=await request(backup.value instanceof File?'restore?confirm=archive':'restore',{method:'POST',body:backup.value instanceof File?backup.value:JSON.stringify({backup:backup.value,confirm:true})});backup.value=null;await load();storageRevision.value++;notice.value=result.missing?'备份已导入，原工作区缺少 '+result.missing+' 个素材':'备份已导入'})}
onMounted(async()=>{try{await load()}catch(reason){error.value=reason.message}finally{loading.value=false}})
</script>
<template>
<main class="library-page profile-page desktop-settings-page app-chrome-page"><StoryAppChrome :tenant-name="profile.tenant_name" minimal />
<StoryLoading v-if="loading" compact message="正在打开本机工作区" />
<template v-else>
  <aside class="profile-sidebar">
    <header class="profile-sidebar-person">
      <b class="desktop-profile-avatar">{{ (profile.nickname || '创').slice(0, 1) }}</b>
      <div><strong :title="profile.nickname">{{ profile.nickname }}</strong><small>桌面本地版 {{ info.version }}</small></div>
    </header>
    <nav aria-label="本机设置">
      <RouterLink v-for="item in creatorSections" :key="item.id" :to="{ name: 'profile', query: { section: item.id } }"
        :class="{ active: section.id === item.id }" :aria-current="section.id === item.id ? 'page' : undefined">
        <WorkbenchIcon :name="item.icon" />{{ item.label }}
      </RouterLink>
    </nav>
  </aside>
  <section class="library-main">
    <header v-if="!['ai-usage', 'overview', 'history'].includes(section.id)" class="library-topbar profile-topbar">
      <div><span>本机工作区</span><i>/</i><strong>{{ section.label }}</strong></div>
    </header>
    <div class="library-content profile-content">
      <LocalOverview v-if="section.id === 'overview'" :profile="profile" :info="info" />
      <GenerationHistory v-else-if="section.id === 'history'" embedded />
      <AiUsage v-else-if="section.id === 'ai-usage'" />
      <section v-else-if="section.id === 'ai'" class="profile-section-content">
        <header class="profile-section-heading"><h1>{{ section.label }}</h1></header>
        <AiSettings embedded />
      </section>
      <section v-else class="profile-section-content"><header class="profile-section-heading"><h1>{{ section.label }}</h1></header><p v-if="error" class="wb-error" role="alert">{{ error }}</p><p v-if="notice" class="studio-local-notice" role="status">{{ notice }}</p>
<template v-if="section.id==='storage'">
<StorageCenter :key="storageRevision" :request="request" :disabled="busy" />
<section class="desktop-settings-card"><h2>备份与恢复</h2><dl><dt>数据目录</dt><dd>{{ info.directory }}</dd><dt>存储方式</dt><dd>SQLite 数据库与本机素材文件</dd></dl><div class="desktop-settings-actions"><button type="button" :disabled="busy" @click="exportBackup">导出备份</button><button type="button" :disabled="busy" @click="restoreFile.click()">导入备份</button><input ref="restoreFile" type="file" accept=".json,.framemark" hidden @change="chooseBackup" /></div><p>备份包含项目和素材，不包含接口密钥。导入时会覆盖相同编号的内容。</p></section>
</template>
<form v-else class="desktop-settings-card desktop-provider-form" @submit.prevent="saveProfile"><label>创作者名称<input v-model="profile.nickname" maxlength="40" required /></label><footer class="desktop-settings-actions"><button type="submit" class="primary" :disabled="busy">保存</button></footer></form>
</section></div></section>
</template>
<WorkbenchOverlay v-if="confirm" title="导入本地备份" @close="confirm=''"><p>备份中的同编号项目和素材会覆盖本机内容。请先导出当前备份。</p><template #footer><button type="button" @click="confirm=''">取消</button><button class="primary" type="button" @click="restore">确认</button></template></WorkbenchOverlay>
</main>
</template>
