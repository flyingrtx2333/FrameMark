<script setup>
import { onMounted, reactive, ref } from 'vue'
import { storyApi } from '@/api/story.js'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import StoryLoading from '@/components/StoryLoading.vue'

const emit = defineEmits(['close', 'merged'])
const loading = ref(true)
const merging = ref('')
const error = ref('')
const groups = ref([])
const keepMap = reactive({})

async function load() {
  loading.value = true
  error.value = ''
  try {
    const result = await storyApi.characterDuplicates()
    groups.value = result?.groups || []
    for (const group of groups.value) keepMap[group.id] = group.suggestedKeepId
  } catch (err) {
    error.value = err.message || '查重失败'
  } finally {
    loading.value = false
  }
}

async function mergeGroup(group) {
  if (merging.value) return
  const keepId = keepMap[group.id] || group.suggestedKeepId
  const removeIds = group.characters.map((c) => c.id).filter((id) => id !== keepId)
  if (!removeIds.length) return
  merging.value = group.id
  error.value = ''
  try {
    const res = await storyApi.mergeCharacters({ keepId, removeIds })
    groups.value = groups.value.filter((g) => g.id !== group.id)
    emit('merged', `已合并 ${res.removed} 个重复角色${res.reboundCast ? `，同步迁移 ${res.reboundCast} 处项目引用` : ''}`)
  } catch (err) {
    error.value = err.message || '合并失败'
  } finally {
    merging.value = ''
  }
}

async function mergeAll() {
  if (merging.value || !groups.value.length) return
  merging.value = 'all'
  error.value = ''
  let removed = 0
  let rebound = 0
  try {
    for (const group of [...groups.value]) {
      const keepId = keepMap[group.id] || group.suggestedKeepId
      const removeIds = group.characters.map((c) => c.id).filter((id) => id !== keepId)
      if (!removeIds.length) continue
      const res = await storyApi.mergeCharacters({ keepId, removeIds })
      removed += Number(res.removed || 0)
      rebound += Number(res.reboundCast || 0)
      groups.value = groups.value.filter((g) => g.id !== group.id)
    }
    emit('merged', `已全部合并，清理 ${removed} 个重复角色${rebound ? `，迁移 ${rebound} 处项目引用` : ''}`)
    emit('close')
  } catch (err) {
    error.value = err.message || '批量合并失败'
    await load()
  } finally {
    merging.value = ''
  }
}

onMounted(load)
</script>

<template>
  <div class="create-project-layer">
    <div class="create-project-backdrop" aria-hidden="true"></div>
    <section class="create-project-panel character-duplicate-panel" role="dialog" aria-modal="true" aria-labelledby="duplicate-character-title">
      <header>
        <div><h2 id="duplicate-character-title">角色查重与合并</h2></div>
        <button type="button" aria-label="关闭查重弹窗" :disabled="Boolean(merging)" @click="emit('close')"><StoryCloseIcon /></button>
      </header>
      <div class="character-duplicate-body">
        <StoryLoading v-if="loading" compact message="正在比对角色图片与名称" />
        <p v-else-if="error" class="create-project-error">{{ error }}</p>
        <p v-else-if="!groups.length" class="character-duplicate-empty">未发现图片相同或同名的重复角色。</p>
        <div v-else class="character-duplicate-groups">
          <section v-for="group in groups" :key="group.id" class="character-duplicate-group">
            <header>
              <strong>{{ group.reason }} · {{ group.characters.length }} 个角色</strong>
              <button type="button" :disabled="Boolean(merging)" @click="mergeGroup(group)">{{ merging === group.id ? '合并中…' : '合并此组' }}</button>
            </header>
            <div class="character-duplicate-options">
              <button v-for="char in group.characters" :key="char.id" type="button"
                :class="{ active: keepMap[group.id] === char.id }" :disabled="Boolean(merging)"
                @click="keepMap[group.id] = char.id">
                <img v-if="char.face_url" :src="char.face_url" :alt="char.name" />
                <span v-else class="character-duplicate-thumb-empty">无图</span>
                <div>
                  <strong>{{ char.name }}</strong>
                  <small>V{{ char.version_no }} · {{ char.locked ? '已锁定' : '草稿' }} · {{ char.projectCount ? `引用 ${char.projectCount} 个项目` : '未引用' }}</small>
                </div>
                <i>{{ keepMap[group.id] === char.id ? '保留' : '合并' }}</i>
              </button>
            </div>
          </section>
        </div>
      </div>
      <footer>
        <button type="button" :disabled="Boolean(merging)" @click="emit('close')">关闭</button>
        <button v-if="groups.length > 1" class="primary" type="button" :disabled="Boolean(merging)" @click="mergeAll">{{ merging === 'all' ? '正在全部合并…' : `全部合并 (${groups.length} 组)` }}</button>
      </footer>
    </section>
  </div>
</template>
