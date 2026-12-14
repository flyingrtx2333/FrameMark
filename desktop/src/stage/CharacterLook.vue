<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { activeSlot, proposeLook, roles } from '../../desktop/stage/character.mjs'
import { applyCharacterStyle, characterStyles, manualFinishes, readStyledVariant, stylePatch } from '../../desktop/stage/character-style.mjs'

const props = defineProps(['node', 'asset', 'report'])
const emit = defineEmits(['preview', 'edit'])
const picker = ref()
const error = ref('')
const draft = ref()
const preview = ref(false)
const current = computed(() => props.node.characterLook)
const count = computed(() => draft.value?.slots.filter(activeSlot).length || 0)
const manual = computed(() => manualFinishes(props.node))
const editable = computed(() => draft.value?.slots.filter(s => activeSlot(s) && !s.locked &&
  !manual.value.some(f => f.slot === s.slot)) ?? [])
const style = computed(() => {
  const styles = new Set(editable.value.map(s => s.characterStyle ?? ''))
  return styles.size > 1 ? 'mixed' : styles.values().next().value ?? ''
})

function setStyle(value) {
  applyCharacterStyle(editable.value, value)
  update()
}

function reset() {
  error.value = ''
  if (preview.value) emit('preview', null)
  preview.value = false
  draft.value =
    props.report && props.asset ? proposeLook(props.report, props.asset.sha, current.value).look : undefined
}
watch([() => props.node.id, () => props.node.asset, current, () => !!props.report], reset, { immediate: true })
onBeforeUnmount(() => {
  if (preview.value) emit('preview', null)
})
function update(s) {
  if (s) {
    s.manual = true
    const row = props.report.rows[s.slot]
    s.emission = activeSlot(s) && row.reduce
  }
  if (preview.value) emit('preview', stylePatch(props.node, draft.value))
}
function togglePreview() {
  preview.value = !preview.value
  emit('preview', preview.value ? stylePatch(props.node, draft.value) : null)
}
function modify(slot) {
  slot.manual = true
  update()
}
async function loadVariant(event) {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return
  const start = draft.value
  try {
    if (file.size > 4 * 1024 ** 2) throw Error('材质文件过大')
    const text = await file.text()
    if (draft.value !== start) return
    draft.value = readStyledVariant(text, props.report, props.asset, start)
    error.value = ''
    update()
  } catch (e) {
    error.value = e instanceof SyntaxError ? '材质文件格式错误' : e.message
  }
}
function saveVariant() {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([JSON.stringify(draft.value, null, 2)], { type: 'application/json' }))
  link.href = url
  link.download = props.asset.name.replace(/\.[^.]+$/, '') + '.look.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function commit(restore) {
  preview.value = false
  emit('preview', null)
  emit('edit', stylePatch(props.node, restore ? undefined : JSON.parse(JSON.stringify(draft.value))))
}
</script>

<template>
  <details v-if="draft?.slots.length" @toggle="!$event.target.open && reset()">
    <summary>角色材质 · {{ current ? '已应用' : '自动识别' }}</summary>
    <small v-if="report.mmd?.missing?.length">缺图 · {{ report.mmd.missing.join('、') }}</small>
    <small v-if="report.mmd?.losses?.length">转换差异 · {{ report.mmd.losses.join('、') }}</small>
    <label v-if="editable.length">角色风格
      <select :value="style" @change="setStyle($event.target.value)">
        <option v-if="style === 'mixed'" value="mixed" disabled>混合</option>
        <option value="">标准</option>
        <option v-for="(label, key) in characterStyles" :key="key" :value="key">{{ label }}</option>
      </select>
    </label>
    <div class="s3-row">
      <button
        :class="{ active: preview }"
        @click="togglePreview"
      >
        {{ preview ? '退出预览' : '预览' }}
      </button>
      <button @click="commit(false)">应用 {{ count }} 项</button>
      <button v-if="current" @click="commit(true)">恢复原材质</button>
    </div>
    <div class="s3-row">
      <button @click="picker.click()">导入材质方案</button>
      <button @click="saveVariant">导出方案</button>
      <input ref="picker" hidden type="file" accept=".json" @change="loadVariant" />
    </div>
    <small v-if="error" role="alert">{{ error }}</small>
    <details v-for="s in draft.slots" :key="s.slot">
      <summary>
        {{ s.slot + 1 }} · {{ report.rows[s.slot].name }} · {{ roles[s.role] }}{{ s.locked ? ' · 锁定' : '' }}
      </summary>
      <small
        >{{ report.rows[s.slot].protected ? '保护发光' : report.rows[s.slot].high ? '高置信' : '待确认' }} ·
        {{ report.rows[s.slot].reasons.join('、') }}</small
      >
      <small v-if="report.rows[s.slot].warnings.length">{{ report.rows[s.slot].warnings.join('、') }}</small>
      <small v-if="manual.some((f) => f.slot === s.slot)">保留手工着色</small>
      <label>锁定<input v-model="s.locked" type="checkbox" @change="update()" /></label>
      <label
        >用途<select
          v-model="s.role"
          :disabled="s.locked || !report.rows[s.slot].used || report.rows[s.slot].protected"
          @change="update(s)"
        >
          <option v-for="(title, key) in roles" :key="key" :value="key">{{ title }}</option>
        </select></label
      >
      <template v-if="activeSlot(s)">
        <label v-if="s.role === 'eye' && report.rows[s.slot].iris"
          >虹膜环境色<input
            v-model.number="s.iris"
            type="range"
            min="0"
            max=".5"
            step=".01"
            :disabled="s.locked"
            @input="modify(s)"
        /></label>
        <label v-if="report.rows[s.slot].emission"
          >修正自发光<input
            v-model="s.emission"
            :disabled="s.locked"
            type="checkbox"
            @change="modify(s)"
        /></label>
        <label v-if="report.rows[s.slot].normal"
          >翻转法线 Y<input
            v-model="s.flipY"
            :disabled="s.locked"
            type="checkbox"
            @change="modify(s)"
        /></label>
        <label
          >透明<select
            v-model="s.alpha"
            :disabled="s.locked"
            @change="modify(s)"
          >
            <option value="source">原始 · {{ report.rows[s.slot].alpha }}</option>
            <option value="OPAQUE">不透明</option>
            <option value="MASK">遮罩</option>
            <option value="BLEND">混合</option>
          </select></label
        >
      </template>
    </details>
  </details>
</template>
