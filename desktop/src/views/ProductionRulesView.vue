<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { clearStorySession, storyApi } from '@/api/story.js'
import StoryAppChrome from '@/components/StoryAppChrome.vue'

const router = useRouter()
const stages = { storyboard: '分镜', video: '视频生成' }
const library = ref(null)
const draft = ref(null)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const notice = ref('')
const original = computed(() => library.value?.rules.find(rule => rule.id === draft.value?.id))
const dirty = computed(() => draft.value &&
  JSON.stringify(draft.value) !== JSON.stringify(original.value && asDraft(original.value)))

function asDraft(rule) {
  return { ...rule, stages: [...rule.stages], keywords: rule.keywords.join('，') }
}

function select(rule) {
  draft.value = rule ? asDraft(rule) : null
  error.value = ''
  notice.value = ''
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    library.value = await storyApi.productionRules()
    select(library.value.rules[0])
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    loading.value = false
  }
}

function addRule() {
  select({ id: crypto.randomUUID(), title: '', instruction: '', enabled: true, stages: ['storyboard', 'video'], match: 'all', keywords: [] })
}

function cancel() {
  select(original.value || library.value.rules[0])
}

async function save() {
  if (saving.value || !draft.value) return
  saving.value = true
  error.value = ''
  notice.value = ''
  const { keywords, ...fields } = draft.value
  const rule = { ...fields, keywords: keywords.split(/[，,、\n]+/).map(value => value.trim()).filter(Boolean) }
  const rules = original.value
    ? library.value.rules.map(item => item.id === rule.id ? rule : item)
    : [...library.value.rules, rule]

  try {
    library.value = await storyApi.saveProductionRules({ revision: library.value.revision, rules })
    select(library.value.rules.find(item => item.id === rule.id))
    notice.value = '已保存'
  } catch (requestError) {
    error.value = requestError.message
  } finally {
    saving.value = false
  }
}

function logout() {
  clearStorySession()
  router.replace({ name: 'home' })
}

onMounted(load)
</script>

<template>
  <main class="app-chrome-page">
    <StoryAppChrome @logout="logout" />
    <section class="production-rules">
      <header class="production-rules__heading">
        <h1>制作规则库</h1>
        <button class="primary" type="button" :disabled="!library || dirty || saving" @click="addRule">新建规则</button>
      </header>

      <p v-if="loading" role="status">正在加载规则</p>
      <div v-else-if="!library" class="production-rules__load-error">
        <p role="alert">{{ error }}</p>
        <button type="button" @click="load">重试</button>
      </div>
      <div v-else class="production-rules__workspace">
        <nav class="production-rules__list" aria-label="制作规则">
          <button
            v-for="rule in library.rules" :key="rule.id" type="button"
            :aria-current="draft?.id === rule.id ? 'true' : undefined"
            :disabled="Boolean(dirty || saving)" @click="select(rule)"
          >
            <strong>{{ rule.title }}</strong>
            <span>{{ rule.enabled ? rule.stages.map(stage => stages[stage]).join(' · ') : '已停用' }}</span>
          </button>
        </nav>

        <form v-if="draft" class="production-rules__editor" @submit.prevent="save">
          <fieldset :disabled="saving" class="production-rules__fields">
            <label class="production-rules__field">
              <span>规则名称</span>
              <input v-model.trim="draft.title" required maxlength="80" />
            </label>
            <label class="production-rules__field">
              <span>规则内容</span>
              <textarea v-model.trim="draft.instruction" required maxlength="600" rows="5"></textarea>
            </label>
            <fieldset class="production-rules__stages">
              <legend>自动应用于</legend>
              <label v-for="(label, stage) in stages" :key="stage">
                <input v-model="draft.stages" type="checkbox" :value="stage" /> {{ label }}
              </label>
            </fieldset>
            <div class="production-rules__match">
              <label class="production-rules__field">
                <span>适用镜头</span>
                <select v-model="draft.match">
                  <option value="all">全部镜头</option>
                  <option value="dialogue">有对白的镜头</option>
                  <option value="keywords">命中关键词的镜头</option>
                </select>
              </label>
              <label v-if="draft.match === 'keywords'" class="production-rules__field">
                <span>关键词</span>
                <input v-model.trim="draft.keywords" required placeholder="例如 跑步，奔跑，冲刺" />
              </label>
            </div>
            <label class="production-rules__enabled"><input v-model="draft.enabled" type="checkbox" /> 启用规则</label>
          </fieldset>
          <footer class="production-rules__actions">
            <p v-if="error" role="alert">{{ error }}</p>
            <p v-else role="status">{{ notice }}</p>
            <button v-if="dirty" type="button" :disabled="saving" @click="cancel">取消修改</button>
            <button class="primary" type="submit" :disabled="!dirty || saving || !draft.stages.length">
              {{ saving ? '保存中…' : '保存规则' }}
            </button>
          </footer>
        </form>
        <p v-else class="production-rules__empty">暂无制作规则</p>
      </div>
    </section>
  </main>
</template>
