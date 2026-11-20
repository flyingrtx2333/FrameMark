<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import WorkbenchOverlay from '@/components/WorkbenchOverlay.vue'
import StoryLoading from '@/components/StoryLoading.vue'
import H3MachineStatus from '@/components/H3MachineStatus.vue'
import { storyApi, saveStoryCreatorProfile } from '@/api/story.js'
const route=useRoute(),profile=ref({}),info=ref({}),config=ref({}),loading=ref(true),busy=ref(false),error=ref(''),notice=ref(''),confirm=ref(''),restoreFile=ref(null),backup=ref(null)
const sections=[{id:'overview',label:'本机总览'},{id:'ai',label:'AI 接口'},{id:'storage',label:'本地数据'},{id:'settings',label:'个人设置'}]
const section=computed(()=>sections.find(item=>item.id===route.query.section)||sections[0])
const machineStatusRevision=ref(0)
async function request(path,options={}){const response=await fetch('/api/local/'+path,{...options,headers:{'Content-Type':'application/json'}});const data=await response.json();if(!response.ok)throw new Error(data.detail||'操作失败');return data}
async function run(action){busy.value=true;error.value='';notice.value='';try{await action()}catch(reason){error.value=reason.message}finally{busy.value=false}}
async function load(){[profile.value,info.value,config.value]=await Promise.all([storyApi.profile(),request('info'),request('settings')]);config.value.apiKey='';config.value.videoApiKey=''}
async function save(){await run(async()=>{await request('settings',{method:'PUT',body:JSON.stringify(config.value)});await load();machineStatusRevision.value++;notice.value='接口设置已保存'})}
async function test(){confirm.value='';await run(async()=>{await request('test',{method:'POST',body:'{}'});notice.value='文本接口连接成功'})}
async function saveProfile(){await run(async()=>{profile.value=await storyApi.updateProfile({nickname:profile.value.nickname});saveStoryCreatorProfile(profile.value);notice.value='已保存'})}
async function exportBackup(){await run(async()=>{const data=await request('backup');const url=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='帧章备份-'+new Date().toISOString().slice(0,10)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);notice.value='备份已导出，不包含接口密钥'})}
async function chooseBackup(event){await run(async()=>{const file=event.target.files[0];if(!file)return;if(file.size>512*1024*1024)throw new Error('备份不能超过 512MB');backup.value=JSON.parse(await file.text());if(backup.value.format!=='framemark-desktop')throw new Error('不是有效的帧章备份');confirm.value='restore'});event.target.value=''}
async function restore(){confirm.value='';await run(async()=>{await request('restore',{method:'POST',body:JSON.stringify({backup:backup.value,confirm:true})});backup.value=null;await load();notice.value='备份已导入'})}
onMounted(async()=>{try{await load()}catch(reason){error.value=reason.message}finally{loading.value=false}})
</script>
<template>
<main class="library-page profile-page desktop-settings-page app-chrome-page"><StoryAppChrome :tenant-name="profile.tenant_name" minimal />
<StoryLoading v-if="loading" compact message="正在打开本机工作区" />
<section v-else class="library-main"><header class="library-topbar profile-topbar"><div><span>本机工作区</span><i>/</i><strong>{{ section.label }}</strong></div></header><div class="library-content profile-content profile-layout"><aside class="profile-sidebar"><header class="profile-sidebar-person"><b class="desktop-profile-avatar">{{ (profile.nickname||'创').slice(0,1) }}</b><div><strong>{{ profile.nickname }}</strong><small>桌面本地版 {{ info.version }}</small></div></header><nav aria-label="本机设置"><RouterLink v-for="item in sections" :key="item.id" :to="{name:'profile',query:{section:item.id}}" :class="{active:section.id===item.id}">{{ item.label }}</RouterLink></nav></aside>
<section class="profile-section-content"><header class="profile-section-heading"><h1>{{ section.label }}</h1></header><p v-if="error" class="wb-error" role="alert">{{ error }}</p><p v-if="notice" class="studio-local-notice" role="status">{{ notice }}</p>
<template v-if="section.id==='overview'"><section class="profile-stat-grid"><article v-for="(value,key) in {项目:profile.stats?.projects,角色:profile.stats?.characters,风格:profile.stats?.styles,生成记录:profile.stats?.generations}" :key="key"><span>{{ key }}</span><strong>{{ value||0 }}</strong></article></section><section class="desktop-settings-card"><h2>工作区</h2><dl><dt>数据位置</dt><dd>{{ info.directory }}</dd><dt>素材文件</dt><dd>{{ info.media }} 个</dd></dl><div class="desktop-settings-actions"><RouterLink class="primary" to="/projects">打开我的项目</RouterLink><RouterLink to="/profile?section=ai">配置 AI 接口</RouterLink></div></section></template>
<template v-else-if="section.id==='ai'">
  <form class="desktop-settings-card desktop-provider-form" @submit.prevent="save">
    <div class="desktop-ai-columns">
      <section aria-labelledby="settings-video-heading">
        <h2 id="settings-video-heading">视频生成</h2>
        <label>运行模式
          <select v-model="config.videoBackend">
            <option value="h3-split">本地 ComfyUI · 双机</option>
            <option value="h3-single">本地 ComfyUI · 单机</option>
            <option value="ark">方舟 API</option>
          </select>
        </label>
        <template v-if="config.videoBackend==='ark'">
          <label>视频接口地址<input v-model="config.videoBaseUrl" type="url" placeholder="https://ark.cn-beijing.volces.com/api/v3" /></label>
          <label>视频 API Key<input v-model="config.videoApiKey" type="password" autocomplete="new-password" :placeholder="config.hasVideoApiKey?'已加密保存；留空保持原密钥':'填写方舟接口密钥'" /></label>
          <label>视频模型<input v-model="config.videoModel" placeholder="模型名称或 Endpoint ID" /></label>
        </template>
        <template v-else>
          <div v-if="config.videoBackend==='h3-split'" class="desktop-settings-columns desktop-machine-fields">
            <label>编码机 SSH 主机<input v-model.trim="config.h3EncodeHost" required /></label>
            <label>编码机端口<input v-model="config.h3EncodePort" type="number" min="1" max="65535" required /></label>
          </div>
          <div class="desktop-settings-columns desktop-machine-fields">
            <label>{{ config.videoBackend==='h3-single'?'SSH 主机':'生成机 SSH 主机' }}<input v-model.trim="config.h3RenderHost" required /></label>
            <label>生成机端口<input v-model="config.h3RenderPort" type="number" min="1" max="65535" required /></label>
          </div>
          <label v-if="config.videoBackend==='h3-single'">ComfyUI 重启脚本<input v-model.trim="config.h3RestartScript" required /></label>
        </template>
      </section>
      <section aria-labelledby="settings-text-image-heading">
        <h2 id="settings-text-image-heading">文本与图像</h2>
        <label>接口地址<input v-model="config.baseUrl" type="url" placeholder="https://你的接口地址/v1" /></label>
        <label>API Key<input v-model="config.apiKey" type="password" autocomplete="new-password" :placeholder="config.hasApiKey?'已加密保存；留空保持原密钥':'填写接口密钥'" /></label>
        <div class="desktop-settings-columns">
          <label>文本模型<input v-model="config.textModel" placeholder="模型名称" /></label>
          <label>图像模型<input v-model="config.imageModel" placeholder="模型名称" /></label>
        </div>
        <div class="desktop-settings-columns">
          <label>漫画解析模型<input v-model.trim="config.comicVisionModel" placeholder="支持图片输入，默认用文本模型" /></label>
          <label>漫画修图模型<input v-model.trim="config.comicEditModel" placeholder="支持遮罩编辑，默认用图像模型" /></label>
        </div>
      </section>
    </div>
    <footer class="desktop-ai-footer">
      <H3MachineStatus :key="machineStatusRevision" />
      <div class="desktop-settings-actions">
        <button type="button" :disabled="busy||!config.textModel" @click="confirm='test'">测试文本连接</button>
        <button class="primary" :disabled="busy" type="submit">{{ busy?'正在保存':'保存接口设置' }}</button>
      </div>
    </footer>
  </form>
</template>
<section v-else-if="section.id==='storage'" class="desktop-settings-card"><h2>本地数据</h2><dl><dt>数据目录</dt><dd>{{ info.directory }}</dd><dt>存储方式</dt><dd>SQLite 数据库与本机素材文件</dd></dl><div class="desktop-settings-actions"><button type="button" :disabled="busy" @click="exportBackup">导出备份</button><button type="button" :disabled="busy" @click="restoreFile.click()">导入备份</button><input ref="restoreFile" type="file" accept=".json" hidden @change="chooseBackup" /></div><p>备份包含项目和素材，不包含接口密钥。导入时会覆盖相同编号的内容。</p></section>
<form v-else class="desktop-settings-card desktop-provider-form" @submit.prevent="saveProfile"><label>创作者名称<input v-model="profile.nickname" maxlength="40" required /></label><footer class="desktop-settings-actions"><button type="submit" class="primary" :disabled="busy">保存</button></footer></form>
</section></div></section>
<WorkbenchOverlay v-if="confirm" :title="confirm==='test'?'测试文本接口':'导入本地备份'" @close="confirm=''"><p>{{ confirm==='test'?'将向已保存的文本接口发送一条测试请求，可能产生服务商费用。':'备份中的同编号项目和素材会覆盖本机内容。请先导出当前备份。' }}</p><template #footer><button type="button" @click="confirm=''">取消</button><button class="primary" type="button" @click="confirm==='test'?test():restore()">确认</button></template></WorkbenchOverlay>
</main>
</template>
