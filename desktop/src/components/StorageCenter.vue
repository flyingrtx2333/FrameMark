<script setup>
import { computed, onMounted, ref } from 'vue'
import WorkbenchOverlay from './WorkbenchOverlay.vue'

const props = defineProps({ request: { type: Function, required: true }, disabled: Boolean })
const report = ref(null), policy = ref(null), pending = ref(false), confirming = ref(false), cleaning = ref(null)
const error = ref(''), notice = ref(''), search = ref(''), limit = ref(30)
const busy = computed(() => props.disabled || pending.value)
const labels = [
  ['masters', 'EXR 母版', '#6286ce'], ['media', '其他素材', 'var(--color-accent)'],
  ['database', '数据库', '#40a595'], ['thumbnails', '缩略图', '#ab86ce'], ['proxies','视频代理','#7585ca'],
  ['exports', '导出缓存', '#c08b50'], ['geometry', '三维代理', '#dfb347'], ['stage', '渲染工作文件', '#bc7783'], ['other', '其他', 'var(--color-text-muted)'],
]
const candidates = computed(() => report.value.candidates.filter(item =>
  (item.label + ' ' + item.name).toLowerCase().includes(search.value.trim().toLowerCase())))
const candidateSize = computed(() => report.value.candidates.reduce((total, item) => total + item.size, 0))

function size(bytes) {
  let unit = 0
  while (bytes >= 1000 && unit < 4) { bytes /= 1000; unit++ }
  return Number(bytes.toFixed(unit ? 2 : 0)) + ' ' + ['B','KB','MB','GB','TB'][unit]
}
async function run(action) {
  if (pending.value || (props.disabled && action !== refresh)) return
  pending.value = true
  error.value = notice.value = ''
  try { await action() }
  catch (reason) { error.value = reason.message }
  finally { pending.value = false }
}
async function refresh() {
  report.value = await props.request('storage')
  policy.value ||= { ...report.value.policy }
}
function save() {
  run(async () => {
    report.value.policy = await props.request('storage/policy', { method: 'PUT', body: JSON.stringify(policy.value) })
    notice.value = '清理设置已保存'
  })
}
function clean() {
  confirming.value = false
  run(async () => {
    const result = await props.request('storage/clean', { method: 'POST', body: JSON.stringify({ confirm: true }) })
    notice.value = '已清理 ' + size(result.removed) + (result.failed ? '，' + result.failed + ' 项未清理' : '')
    await refresh()
  })
}
function cleanProject() {
  const target = cleaning.value
  cleaning.value = null
  if (!target) return
  run(async () => {
    const result = await props.request('storage/project-clean', { method: 'POST', body: JSON.stringify({ confirm: true, projectId: target.id }) })
    const kept = result.kept ? `，保留共用素材 ${result.kept} 个（${size(result.keptBytes)}）` : ''
    notice.value = `已清理《${target.title}》，释放 ${size(result.removed)}${result.failed ? `，${result.failed} 项未清理` : ''}${kept}`
    await refresh()
  })
}
onMounted(() => run(refresh))
</script>

<template>
  <div class="storage-center" :aria-busy="pending">
    <section class="desktop-settings-card">
      <div class="storage-line">
        <div>
          <strong v-if="report" class="storage-total">{{ size(report.total) }}</strong>
          <span v-if="report"> 工作区 · 磁盘可用 {{ size(report.available) }} / {{ size(report.capacity) }}</span>
          <span v-else>{{ pending ? '正在统计本机文件…' : '无法读取工作区' }}</span>
        </div>
        <div class="desktop-settings-actions"><button :disabled="busy" @click="run(refresh)">{{ pending ? '处理中…' : '刷新' }}</button></div>
      </div>
      <p v-if="error" role="alert" class="wb-error">{{ error }}</p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <template v-if="report">
        <p v-if="report.performance">
          帧章进程 · CPU {{ report.performance.cpu.toFixed(1) }}% · 内存 {{ size(report.performance.memory) }}
          · {{ ({export:'导出中',proxy:'代理转码中',thumbnail:'缩略图生成中'})[report.queue.active] || '媒体队列空闲' }}
          <span v-if="report.queue.waiting"> · 排队 {{ report.queue.waiting }}</span>
        </p>
        <div class="storage-bar" aria-hidden="true">
          <span v-for="[key,,color] in labels" :key="key" :style="{background:color, flexGrow:report.groups[key]}" />
        </div>
        <div class="storage-breakdown">
          <div v-for="[key,label,color] in labels" :key="key">
            <i :style="{ background:color }" />{{ label }}<b>{{ size(report.groups[key]) }}</b>
          </div>
        </div>
        <p v-if="report.skipped">已跳过 {{ report.skipped }} 个链接或不可用文件</p>
      </template>
    </section>

    <template v-if="report && policy">
      <section class="desktop-settings-card">
        <div class="storage-line">
          <h2>可重建缓存 · {{ size(report.cleanable) }}</h2>
          <div class="desktop-settings-actions"><button :disabled="busy || !report.cleanable" @click="confirming=true">清理缓存</button></div>
        </div>
        <form class="storage-policy desktop-settings-actions" @submit.prevent="save">
          <label><input v-model="policy.enabled" :disabled="busy" type="checkbox" />自动清理</label>
          <label>上限 <input v-model.number="policy.limitMiB" type="number" required min="16" max="1048576" :disabled="busy || !policy.enabled" /> MiB</label>
          <label>保留 <input v-model.number="policy.days" type="number" required min="1" max="365" :disabled="busy || !policy.enabled" /> 天</label>
          <button class="primary" :disabled="busy || JSON.stringify(policy) === JSON.stringify(report.policy)">保存</button>
        </form>
        <p v-if="policy.enabled">启动或保存后约 1 分钟检查，此后每天检查。先清理过期缓存，超出上限时再从最旧的开始清理。</p>
      </section>

      <section class="desktop-settings-card">
        <div class="storage-line"><h2>项目素材 · {{ report.projects.length }}</h2><span>跨项目共享 {{ size(report.shared) }}，各项目分别计入</span></div>
        <div class="storage-table">
          <table>
            <thead><tr><th>项目</th><th>文件</th><th>其中 EXR</th><th>合计</th><th>可释放</th><th>操作</th></tr></thead>
            <tbody><tr v-for="item in report.projects" :key="item.id">
              <td>{{ item.title }}</td><td>{{ item.count }}</td><td>{{ item.masters ? size(item.masters) : '—' }}</td><td>{{ size(item.bytes) }}</td>
              <td :title="item.sharedCount ? `另有 ${item.sharedCount} 个共用文件（${size(item.sharedBytes)}）保留` : ''">{{ item.exclusiveCount ? size(item.exclusiveBytes) : '—' }}</td>
              <td><button type="button" :disabled="busy || !item.exclusiveCount" :title="item.exclusiveCount ? '删除项目并清理专属素材' : '没有可清理的专属素材'" @click="cleaning=item">清理</button></td>
            </tr></tbody>
          </table>
        </div>
      </section>
      <details class="desktop-settings-card">
        <summary>未发现引用 · {{ report.candidates.length }} 个文件 · {{ size(candidateSize) }}</summary>
        <p>仅供核对。外部使用情况无法确认，清理缓存会保留这些文件。</p>
        <input v-model="search" type="search" aria-label="搜索素材文件" placeholder="搜索文件名" @input="limit=30" />
        <div class="storage-table">
          <table>
            <thead><tr><th>文件</th><th>素材库</th><th>大小</th></tr></thead>
            <tbody><tr v-for="item in candidates.slice(0, limit)" :key="item.name">
              <td>{{ item.label }}<small v-if="item.label !== item.name">{{ item.name }}</small></td>
              <td>{{ item.registered ? '已登记' : '未登记' }}</td><td>{{ size(item.size) }}</td>
            </tr></tbody>
          </table>
          <div v-if="limit < candidates.length" class="desktop-settings-actions"><button @click="limit+=50">显示更多</button></div>
        </div>
      </details>
    </template>
    <WorkbenchOverlay v-if="confirming" title="清理可重建缓存？" @close="confirming=false">
      <p>将清理当前工作区的缩略图、导出缓存和三维代理，预计 {{ size(report.cleanable) }}。原始素材、母版和项目版本都会保留。</p>
      <template #footer>
        <button @click="confirming=false">取消</button>
        <button class="primary" :disabled="busy" @click="clean">确认清理</button>
      </template>
    </WorkbenchOverlay>
    <WorkbenchOverlay v-if="cleaning" title="清理项目及专属素材？" :busy="pending" @close="cleaning=null">
      <p>将删除项目《{{ cleaning.title }}》及其专属素材，预计释放 {{ size(cleaning.exclusiveBytes) }}（{{ cleaning.exclusiveCount }} 个文件）。项目内的剧本、分镜、版本和生成记录也会一并删除。</p>
      <p v-if="cleaning.sharedCount">另有 {{ cleaning.sharedCount }} 个文件（{{ size(cleaning.sharedBytes) }}）与其他项目或素材库共用，会保留。</p>
      <p>此操作不可恢复。</p>
      <template #footer>
        <button @click="cleaning=null">取消</button>
        <button class="primary" :disabled="busy" @click="cleanProject">确认清理</button>
      </template>
    </WorkbenchOverlay>
  </div>
</template>
