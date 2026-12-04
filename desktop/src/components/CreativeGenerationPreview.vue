<script setup>
import { computed, ref, watch } from 'vue'
import WorkbenchIcon from './WorkbenchIcon.vue'

const props = defineProps({ preview: { type: Object, required: true } })
const sections = [
  { key: 'script', label: '剧本', icon: 'file' },
  { key: 'shots', label: '分镜', icon: 'batch' },
  { key: 'characters', label: '角色', icon: 'image' },
  { key: 'scenes', label: '场景', icon: 'image' },
]
const manualSection = ref('')
const scrollPanel = ref(null)
const section = computed(() => sections.find(item => item.key === (manualSection.value || props.preview.section)) || sections[0])
const assets = computed(() => props.preview[section.value.key])
const shotTotal = computed(() => props.preview.shots.reduce((total, shot) => total + Number(shot.duration_seconds || 0), 0))
const assetStatus = { pending: '待生成', running: '生成中', failed: '生成失败' }

watch(section, () => {
  if (scrollPanel.value) scrollPanel.value.scrollTop = 0
})
</script>

<template>
  <aside class="creative-result-preview" aria-label="创作预览">
    <nav aria-label="预览内容">
      <button v-for="item in sections" :key="item.key" type="button" :aria-pressed="section.key === item.key"
        @click="manualSection = item.key">
        {{ item.label }}
      </button>
    </nav>
    <div ref="scrollPanel" class="creative-result-preview__body">
      <p v-if="section.key === 'script' && preview.script" class="creative-result-preview__script">{{ preview.script }}</p>
      <template v-else-if="section.key === 'shots' && preview.shots.length">
        <p class="creative-result-preview__total">{{ preview.shots.length }} 镜 · {{ shotTotal }} 秒</p>
        <details v-for="shot in preview.shots" :key="shot.id">
          <summary>
            <span>镜头 {{ shot.segment_index }}</span>
            <small>{{ shot.duration_seconds }} 秒</small>
          </summary>
          <p>{{ shot.video_prompt }}</p>
        </details>
      </template>
      <ul v-else-if="['characters', 'scenes'].includes(section.key) && assets?.length"
        class="creative-result-preview__assets" :class="{ 'is-scenes': section.key === 'scenes' }">
        <li v-for="asset in assets" :key="asset.id">
          <div :class="{ 'is-running': asset.state === 'running' }">
            <img v-if="asset.imageUrl" :src="asset.imageUrl" :alt="asset.name" />
            <template v-else>
              <WorkbenchIcon name="image" />
              <small>{{ assetStatus[asset.state] || assetStatus.pending }}</small>
            </template>
          </div>
          <strong :title="asset.name">{{ asset.name }}</strong>
        </li>
      </ul>
      <div v-else class="creative-result-preview__empty">
        <WorkbenchIcon :name="section.icon" />
        <span>{{ section.key === preview.section ? `正在生成${section.label}` : `${section.label}待生成` }}</span>
      </div>
    </div>
  </aside>
</template>
