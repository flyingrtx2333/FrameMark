<script setup>
import StorySelect from '@/components/StorySelect.vue'
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { authApi, clearStorySession, hasStorySession, storyApi } from '@/api/story.js'
import StoryAppChrome from '@/components/StoryAppChrome.vue'
import { templateDraft, templateInputs, templateSavePayload } from '@/utils/videoTemplates.js'

const route = useRoute()
const router = useRouter()
const adminMode = computed(() => route.meta.templateAdmin === true)
const user = ref({})
const signedIn = ref(hasStorySession())
const items = ref([])
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const keyword = ref('')
const models = ref([])
const draft = ref(null)
const selected = ref(null)
const replacements = ref({})
const previews = ref({})
const quote = ref(null)
const requestKey = ref('')
const hasMore = ref(false)
let epoch = 0
const visible = computed(() => items.value.filter(item => `${item.name} ${item.description}`.includes(keyword.value.trim())))
const currentModel = computed(() => models.value.find(model => model.model_name === draft.value?.config.modelName))
const states = { DRAFT: '草稿', PUBLISHED: '已发布', OFFLINE: '已下架' }
function credits(value) { return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 }).format(Number(value)) }

function login() { router.push({ name: 'home', query: { auth: 'login', redirect: route.fullPath } }) }
function logout() { clearStorySession(); signedIn.value = false; user.value = {}; selected.value = null; draft.value = null; epoch++; router.replace('/') }
function invalidateQuote() { quote.value = null; requestKey.value = '' }
function focusPanel() { nextTick(() => document.getElementById('template-panel-title')?.focus()) }

async function load(more = false) {
  const current = ++epoch
  loading.value = true; error.value = ''
  if (!more) { selected.value = null; draft.value = null; invalidateQuote() }
  try {
    signedIn.value = hasStorySession()
    const profile = signedIn.value ? await authApi.me() : {}
    if (current !== epoch) return
    user.value = profile
    if (adminMode.value && !profile.is_developer) throw new Error('仅平台管理员可以管理拍同款模板')
    const rows = adminMode.value ? await storyApi.adminVideoTemplates() : await storyApi.videoTemplates({ limit: 50, offset: more ? items.value.length : 0 })
    if (current !== epoch) return
    items.value = more ? [...items.value, ...rows] : rows
    hasMore.value = !adminMode.value && rows.length === 50
    if (adminMode.value) {
      const options = await storyApi.videoOptions()
      if (current === epoch) models.value = options.models || []
    }
  } catch (err) { if (current === epoch) error.value = err.message }
  finally { if (current === epoch) loading.value = false }
}

function edit(item = null) {
  draft.value = templateDraft(item); notice.value = ''; error.value = ''
  if (!item && models.value.length) { draft.value.config.modelName = models.value[0].model_name; modelChanged() }
  focusPanel()
}
function modelChanged() {
  const model = currentModel.value
  if (!model) return
  draft.value.config.resolution = model.resolutions?.[0] || '768p'
  draft.value.config.durationSeconds = model.duration_seconds?.[0] || 5
  draft.value.config.generateAudio = !!model.supports_audio
}
async function action(callback) {
  if (busy.value) return
  const current = epoch
  busy.value = true; error.value = ''; notice.value = ''
  try { await callback(current) }
  catch (err) { if (current === epoch) error.value = err.message }
  finally { busy.value = false }
}
async function upload(event, target, slot = null) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  const expected = target === 'example' ? 'video' : target === 'replacement' ? slot.media_type : target === 'reference' ? null : 'image'
  const type = file.type.startsWith('video/') ? 'video' : file.type.startsWith('image/') ? 'image' : ''
  if (!type || (expected && type !== expected)) { error.value = '请选择符合要求的图片或视频'; return }
  await action(async current => {
    const asset = await storyApi.uploadMedia(file, type === 'video' ? 'segment_video_reference_source' : 'quick_video_reference')
    if (current !== epoch) return
    if (target === 'cover') { draft.value.coverAssetId = asset.id; draft.value.coverUrl = asset.url }
    else if (target === 'example') { draft.value.exampleAssetId = asset.id; draft.value.exampleUrl = asset.url }
    else if (target === 'reference') draft.value.slots.push({ assetId: asset.id, label: file.name.slice(0, 80), replaceable: false, url: asset.url, mediaType: type })
    else { replacements.value[slot.key] = asset.id; previews.value[slot.key] = asset.url; invalidateQuote() }
  })
}
async function save() {
  if (!draft.value.coverAssetId) { error.value = '请上传模板封面'; return }
  await action(async () => {
    await storyApi.saveVideoTemplate(draft.value.id, templateSavePayload(draft.value))
    await load(); notice.value = '草稿已保存，发布后显示在拍同款中'
  })
}
async function setStatus(item, status) {
  await action(async () => {
    await storyApi.publishVideoTemplate(item.id, { status, version: item.version })
    await load(); notice.value = status === 'PUBLISHED' ? '模板已发布' : '模板已下架'
  })
}
async function choose(item) {
  await action(async current => {
    const template = await storyApi.videoTemplate(item.id)
    if (current !== epoch) return
    selected.value = template; replacements.value = {}; previews.value = {}; invalidateQuote(); focusPanel()
  })
}
async function estimate() {
  if (!signedIn.value) { login(); return }
  await action(async current => {
    const result = await storyApi.estimateVideoTemplate(selected.value.id, templateInputs(selected.value, replacements.value))
    if (current !== epoch) return
    quote.value = result; requestKey.value = crypto.randomUUID()
  })
}
async function generate() {
  if (!quote.value?.sufficient || !requestKey.value) return
  await action(async current => {
    const result = await storyApi.generateVideoTemplate(selected.value.id, {
      ...templateInputs(selected.value, replacements.value), confirmCost: true, idempotencyKey: requestKey.value,
    })
    if (current !== epoch) return
    window.dispatchEvent(new CustomEvent('story:quick-videos-updated'))
    router.push({ name: 'generation-history', query: { record: result.id } })
  })
}
function sessionChanged() { epoch++; selected.value = null; draft.value = null; invalidateQuote(); load() }
onMounted(() => { load(); window.addEventListener('story:unauthorized', sessionChanged); window.addEventListener('storage', sessionChanged) })
onBeforeUnmount(() => { epoch++; window.removeEventListener('story:unauthorized', sessionChanged); window.removeEventListener('storage', sessionChanged) })
watch(adminMode, () => load())
</script>

<template>
  <main class="library-page app-chrome-page template-page">
    <StoryAppChrome :authenticated="signedIn" :tenant-name="user.tenant_name" @login="login" @register="login" @logout="logout" />
    <section class="library-main">
      <header class="library-topbar template-topbar">
        <h1>{{ adminMode ? '拍同款模板管理' : '拍同款' }}</h1>
        <nav aria-label="模板导航">
          <RouterLink v-if="adminMode" to="/templates">查看已发布模板</RouterLink>
          <RouterLink v-else-if="user.is_developer" to="/admin/video-templates">管理模板</RouterLink>
          <button v-if="adminMode && user.is_developer" class="primary" :disabled="busy || loading" @click="edit()">新建模板</button>
        </nav>
      </header>
      <div class="library-content template-content" :aria-busy="loading || busy">
        <div v-if="error" role="alert" class="template-message">{{ error }} <button :disabled="busy" @click="load()">刷新列表</button></div>
        <p v-if="notice" role="status">{{ notice }}</p>
        <p v-if="loading" role="status">正在读取模板…</p>
        <template v-if="!adminMode || user.is_developer">
          <label class="template-search">搜索模板<input v-model="keyword" type="search" placeholder="输入模板名称" /></label>
          <div class="template-layout" :class="{ 'has-panel': draft || selected }">
            <section aria-label="模板列表">
              <p v-if="!loading && !visible.length">{{ keyword ? '没有找到匹配的模板' : adminMode ? '还没有模板，点击新建模板开始配置' : '暂无已发布模板' }}</p>
              <div class="template-grid">
                <article v-for="item in visible" :key="item.id" class="template-card">
                  <img :src="item.cover_url" :alt="item.name" loading="lazy" />
                  <div class="template-card-body">
                    <h2>{{ item.name }}</h2>
                    <p v-if="item.description">{{ item.description }}</p>
                    <small>{{ item.spec.durationSeconds }} 秒 · {{ item.spec.aspectRatio }} · {{ item.spec.resolution }}<template v-if="adminMode"> · {{ states[item.status] }}</template></small>
                    <div class="template-actions">
                      <template v-if="adminMode">
                        <button :disabled="busy" @click="edit(item)">编辑</button>
                        <button v-if="item.status !== 'PUBLISHED'" :disabled="busy" @click="setStatus(item, 'PUBLISHED')">发布</button>
                        <button v-else :disabled="busy" @click="setStatus(item, 'OFFLINE')">下架</button>
                      </template>
                      <button v-else class="primary" :disabled="busy" @click="choose(item)">拍同款</button>
                    </div>
                  </div>
                </article>
              </div>
              <button v-if="hasMore" :disabled="loading || busy" @click="load(true)">加载更多</button>
            </section>
            <form v-if="draft" class="template-panel" @submit.prevent="save">
              <h2 id="template-panel-title" tabindex="-1">{{ draft.id ? '编辑模板' : '新建模板' }}</h2>
              <p v-if="draft.id">保存后转为草稿，需要重新发布。</p>
              <fieldset :disabled="busy">
                <label>模板名称<input v-model="draft.name" required maxlength="100" /></label>
                <label>模板描述<textarea v-model="draft.description" maxlength="500" rows="2" /></label>
                <label>封面图片<input type="file" accept="image/*" @change="upload($event, 'cover')" /></label>
                <img v-if="draft.coverUrl" :src="draft.coverUrl" alt="封面预览" class="template-preview" />
                <label>示例视频（可选）<input type="file" accept="video/*" @change="upload($event, 'example')" /></label>
                <video v-if="draft.exampleUrl" :src="draft.exampleUrl" controls preload="metadata" class="template-preview" />
                <button v-if="draft.exampleUrl" type="button" @click="draft.exampleAssetId = null; draft.exampleUrl = ''">移除示例</button>
                <label>固定提示词<textarea v-model="draft.config.prompt" required minlength="2" maxlength="5000" rows="6" /></label>
                <label>生成模型<StorySelect v-model="draft.config.modelName" aria-label="生成模型" :options="models.map(model=>({value:model.model_name,label:model.display_name || model.model_name}))" :disabled="busy" @change="modelChanged" /></label>
                <div class="template-fields">
                  <label>分辨率<StorySelect v-model="draft.config.resolution" aria-label="分辨率" :options="currentModel?.resolutions || []" :disabled="busy" /></label>
                  <label>时长<StorySelect v-model="draft.config.durationSeconds" aria-label="时长" :options="(currentModel?.duration_seconds || []).map(value=>({value,label:`${value} 秒`}))" :disabled="busy" /></label>
                  <label>画面比例<StorySelect v-model="draft.config.aspectRatio" aria-label="画面比例" :options="['9:16','16:9']" :disabled="busy" /></label>
                </div>
                <label class="template-check"><input v-model="draft.config.generateAudio" type="checkbox" :disabled="!currentModel?.supports_audio" />生成声音</label>
                <h3>参考素材</h3>
                <label>添加参考图或视频<input type="file" accept="image/*,video/*" :disabled="draft.slots.length >= 12" @change="upload($event, 'reference')" /></label>
                <article v-for="(slot, index) in draft.slots" :key="index" class="template-slot">
                  <img v-if="slot.mediaType === 'image'" :src="slot.url" alt="参考图片" class="template-preview" />
                  <video v-else :src="slot.url" controls preload="metadata" class="template-preview" />
                  <label>素材名称<input v-model="slot.label" required maxlength="80" /></label>
                  <label class="template-check"><input v-model="slot.replaceable" type="checkbox" />允许用户替换</label>
                  <button type="button" @click="draft.slots.splice(index, 1)">移除素材</button>
                </article>
                <div class="template-actions"><button class="primary" type="submit">{{ busy ? '保存中…' : '保存草稿' }}</button><button type="button" @click="draft = null">取消</button></div>
              </fieldset>
            </form>
            <section v-else-if="selected" class="template-panel" aria-labelledby="template-panel-title">
              <h2 id="template-panel-title" tabindex="-1">{{ selected.name }}</h2>
              <video v-if="selected.example_url" :src="selected.example_url" controls preload="metadata" class="template-preview" />
              <p v-if="selected.description">{{ selected.description }}</p>
              <p>{{ selected.spec.durationSeconds }} 秒 · {{ selected.spec.aspectRatio }} · {{ selected.spec.resolution }}</p>
              <fieldset :disabled="busy">
                <legend>生成素材</legend>
                <p v-if="!selected.slots.length">按模板直接生成</p>
                <article v-for="slot in selected.slots" :key="slot.key" class="template-slot">
                  <h3>{{ slot.label }} <small>{{ slot.replaceable ? '可替换' : '固定素材' }}</small></h3>
                  <img v-if="slot.media_type === 'image'" :src="previews[slot.key] || slot.url" :alt="slot.label" class="template-preview" />
                  <video v-else :src="previews[slot.key] || slot.url" controls preload="metadata" class="template-preview" />
                  <label v-if="slot.replaceable">替换{{ slot.media_type === 'image' ? '图片' : '视频' }}<input type="file" :accept="slot.media_type === 'image' ? 'image/*' : 'video/*'" @change="upload($event, 'replacement', slot)" /></label>
                  <button v-if="replacements[slot.key]" @click="delete replacements[slot.key]; delete previews[slot.key]; invalidateQuote()">恢复模板素材</button>
                </article>
                <div v-if="quote" role="status" class="template-quote">
                  <p>{{ quote.billing_mode === 'BYOK' ? '使用已配置的模型接口，费用由服务商结算' : `本次预冻结 ${credits(quote.reserve_amount_credits)} 积分，完成后按实际用量结算` }}</p>
                  <p v-if="!quote.sufficient">请先在「个人中心 → AI 接口」配置视频模型。</p>
                  <button class="primary" :disabled="!quote.sufficient" @click="generate">确认费用并生成</button>
                </div>
                <div class="template-actions"><button v-if="!quote" class="primary" @click="estimate">{{ signedIn ? '查看费用' : '登录后拍同款' }}</button><button @click="selected = null; invalidateQuote()">关闭</button></div>
              </fieldset>
            </section>
          </div>
        </template>
      </div>
    </section>
  </main>
</template>
