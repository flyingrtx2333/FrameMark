<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { promptMentionParts } from '@/utils/promptMentions.js'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'

const props = defineProps({ modelValue: { type: String, default: '' }, references: { type: Array, default: () => [] }, placeholder: String, label: { type: String, default: '分镜脚本' }, disabled: Boolean })
const emit = defineEmits(['update:modelValue', 'reference', 'unlink'])
const editor = ref(null)
const query = ref(null)
const selected = ref(0)
const preview = ref(null)
let previewCloseTimer
let composing = false
let focused = false
let lastInput = ''
let beforeOffset = 0
const undo = [], redo = []
const candidates = computed(() => query.value === null ? [] : props.references.filter(item => item.name?.includes(query.value)).slice(0, 8))
const referenceKinds = { '角': '角色', '景': '场景', '物': '道具', '图': '分镜图' }
const mentionParts = value => promptMentionParts(value, props.references, { markPlain: true })

function showPreview(chip, reference) {
  cancelPreviewClose()
  const rect = chip.getBoundingClientRect()
  const margin = 12
  const gap = 6
  const captionSpace = 44
  const maxImageHeight = 224
  const width = Math.min(reference.url ? 288 : 208, window.innerWidth - margin * 2)
  const above = rect.top - gap - margin
  const below = window.innerHeight - rect.bottom - gap - margin
  const preferredHeight = captionSpace + (reference.url ? maxImageHeight : 0)
  const openAbove = above >= preferredHeight || above >= below
  preview.value = {
    ...reference,
    style: {
      width: `${width}px`,
      left: `${Math.max(margin, Math.min((rect.left + rect.right - width) / 2, window.innerWidth - width - margin))}px`,
      ...(openAbove ? { bottom: `${window.innerHeight - rect.top + gap}px` } : { top: `${rect.bottom + gap}px` }),
      '--preview-image-height': `${Math.max(0, Math.min(maxImageHeight, (openAbove ? above : below) - captionSpace))}px`,
    },
  }
}

function cancelPreviewClose() {
  clearTimeout(previewCloseTimer)
}

function hidePreview() {
  cancelPreviewClose()
  preview.value = null
}

function unlinkCharacter() {
  if (props.disabled || !preview.value?.bound || preview.value.kind !== '角') return
  emit('unlink', preview.value)
  hidePreview()
}

function schedulePreviewClose() {
  cancelPreviewClose()
  previewCloseTimer = setTimeout(hidePreview, 140)
}

function dismissPreview(event) {
  if (event.key !== 'Escape' || !preview.value) return
  hidePreview()
  event.stopPropagation()
}

function readText(root) {
  let text = ''
  const children = [...root.childNodes]
  if (children.length === 1 && children[0].nodeName === 'BR') return ''
  for (const [index, node] of children.entries()) {
    if (node.nodeType === Node.TEXT_NODE) { text += node.textContent; continue }
    if (node.nodeType !== Node.ELEMENT_NODE) continue
    if (node.dataset?.terminalBreak && index === children.length - 1) continue
    if (node.dataset.value !== undefined && node.classList.contains('story-prompt-mention')) { text += node.dataset.value; continue }
    if (node.nodeName === 'BR') { text += '\n'; continue }
    const block = ['DIV', 'P'].includes(node.nodeName)
    const previous = children[index - 1]
    if (block && index && (['DIV', 'P'].includes(previous.nodeName) || !text.endsWith('\n'))) text += '\n'
    // A browser-created empty line contains a placeholder BR, not another line.
    if (!(block && node.childNodes.length === 1 && node.firstChild.nodeName === 'BR')) text += readText(node)
  }
  return text
}
function terminalBreak() { const br = document.createElement('br'); br.dataset.terminalBreak = 'true'; return br }

function render() {
  if (!editor.value || composing) return
  hidePreview()
  const fragment = document.createDocumentFragment()
  for (const part of mentionParts(props.modelValue)) {
    if (!part.reference) { fragment.append(document.createTextNode(part.text)); continue }
    const chip = document.createElement('span')
    chip.className = 'story-prompt-mention'
    chip.dataset.kind = part.reference.kind
    chip.dataset.bound = String(Boolean(part.reference.bound))
    chip.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse' && !event.buttons) showPreview(chip, part.reference)
    })
    chip.addEventListener('pointerleave', schedulePreviewClose)
    if (part.explicit) {
      chip.contentEditable = 'false'
      chip.dataset.value = part.text
    }
    if (part.reference.bound && part.reference.url) {
      const image = document.createElement('img')
      image.src = part.reference.url
      image.alt = ''
      image.draggable = false
      image.contentEditable = 'false'
      chip.append(image)
    }
    chip.append(document.createTextNode(part.reference.label || part.text))
    fragment.append(chip)
  }
  // A terminal break keeps Chromium's Select All range over the final newline.
  if (props.modelValue.endsWith('\n')) fragment.append(terminalBreak())
  editor.value.replaceChildren(fragment)
  lastInput = props.modelValue
}

function caretOffset() {
  const selection = window.getSelection()
  if (!selection?.rangeCount || !editor.value?.contains(selection.anchorNode)) return null
  const range = selection.getRangeAt(0).cloneRange()
  range.selectNodeContents(editor.value); range.setEnd(selection.anchorNode, selection.anchorOffset)
  return readText(range.cloneContents()).length
}

function refreshQuery() {
  const offset = caretOffset()
  const match = offset === null ? null : readText(editor.value).slice(0, offset).match(/@([^@\s，。；：、！？]{0,30})$/u)
  query.value = match ? match[1] : null
  selected.value = 0
}

function caretRange(offset) {
  const range = document.createRange()
  let remaining = offset
  for (const node of editor.value.childNodes) {
    const isText = node.nodeType === Node.TEXT_NODE
    const editableMention = !isText && node.classList?.contains('story-prompt-mention') && node.dataset.value === undefined
    const length = isText || editableMention ? node.textContent.length : node.dataset?.value?.length || 0
    if (remaining <= length) {
      if (isText || editableMention) range.setStart(isText ? node : node.lastChild, remaining)
      else range.setStartAfter(node)
      range.collapse(true)
      return range
    }
    remaining -= length
  }
  range.selectNodeContents(editor.value); range.collapse(false)
  return range
}

function selectCaret(range) {
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
}

function restoreCaret(offset) {
  selectCaret(caretRange(offset))
}

function revealText(offset) {
  const field = editor.value
  if (!field) return
  const range = caretRange(offset)
  if (!props.disabled) {
    field.focus({ preventScroll: true })
    selectCaret(range)
  }
  const top = range.getBoundingClientRect().top
  field.scrollTop += top - field.getBoundingClientRect().top - 8
}

defineExpose({ revealText })

function input() {
  if (composing) return
  const offset = caretOffset()
  const next = readText(editor.value)
  if (next !== lastInput) { undo.push({ value:lastInput, offset:beforeOffset }); if (undo.length > 100) undo.shift(); redo.length = 0 }
  lastInput = next
  if (lastInput.endsWith('\n') && editor.value.lastChild?.nodeName !== 'BR') editor.value.append(terminalBreak())
  emit('update:modelValue', lastInput)
  refreshQuery()
  const expected = query.value === null ? mentionParts(next).filter(part => part.reference).map(part => part.text) : null
  const displayed = [...editor.value.querySelectorAll('.story-prompt-mention')].map(chip => chip.dataset.value ?? chip.textContent)
  const needsMentions = expected && (expected.length !== displayed.length || expected.some((text, index) => text !== displayed[index]))
  if (needsMentions || editor.value.querySelector('div,p,br:not([data-terminal-break])')) {
    nextTick(() => { if (focused && !composing) { render(); restoreCaret(offset ?? lastInput.length); refreshQuery() } })
  }
}


function insertText(text) {
  // Insert text only; our history also survives canonicalizing browser line breaks.
  document.execCommand('insertText', false, text)
  input()
}

function selectReference(item) {
  const offset = caretOffset()
  if (offset === null || query.value === null) return
  const selection = window.getSelection()
  const range = selection.getRangeAt(0)
  if (range.startContainer.nodeType !== Node.TEXT_NODE) return
  const start = range.startOffset - query.value.length - 1
  if (start < 0) return
  range.setStart(range.startContainer, start)
  const queryLength = query.value.length
  insertText(`@${item.name} `)
  query.value = null
  nextTick(() => { render(); restoreCaret(offset - queryLength + item.name.length + 1) })
  emit('reference', item)
}

function history(backwards) {
  const source = backwards ? undo : redo, target = backwards ? redo : undo
  const snapshot = source.pop()
  if (!snapshot) return
  target.push({ value:lastInput, offset:caretOffset() ?? lastInput.length })
  lastInput = snapshot.value; emit('update:modelValue', snapshot.value)
  nextTick(() => { render(); restoreCaret(snapshot.offset); refreshQuery() })
}
function beforeInput(event) {
  beforeOffset = caretOffset() ?? lastInput.length
  if (['historyUndo', 'historyRedo'].includes(event.inputType)) { event.preventDefault(); history(event.inputType === 'historyUndo') }
}
function preventImageDrop(event) {
  const data = event.dataTransfer
  if (data?.types.includes('Files') || data?.types.includes('text/uri-list') || /<img\b/i.test(data?.getData('text/html') || '')) {
    event.preventDefault()
  }
}
function keydown(event) {
  if ((event.metaKey || event.ctrlKey) && !composing) {
    if (event.key.toLowerCase() === 'z') { event.preventDefault(); history(!event.shiftKey); return }
    if (event.key.toLowerCase() === 'y') { event.preventDefault(); history(false); return }
  }
  if (composing || event.isComposing) return
  if (candidates.value.length && ['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) {
    event.preventDefault()
    if (event.key === 'Escape') query.value = null
    else if (event.key === 'Enter') selectReference(candidates.value[selected.value])
    else selected.value = (selected.value + (event.key === 'ArrowDown' ? 1 : -1) + candidates.value.length) % candidates.value.length
  } else if (event.key === 'Enter') { event.preventDefault(); insertText('\n') }
}

function blur() { focused = false; query.value = null; nextTick(render) }
watch(() => props.modelValue, value => { if (!focused || value !== lastInput) { if (focused && value !== lastInput) { undo.push({value:lastInput,offset:caretOffset() ?? lastInput.length}); redo.length = 0 } render() } })
watch(() => props.references, () => { if (!focused) render() }, { deep: true })
watch(() => JSON.stringify(props.references.filter(item => item.bound).map(item => [item.id, item.label])), () => {
  if (focused && !composing && query.value === null) {
    const offset = caretOffset()
    render()
    if (offset !== null) restoreCaret(offset)
  }
})
onMounted(() => {
  render()
  window.addEventListener('resize', hidePreview)
  window.addEventListener('scroll', hidePreview, true)
  window.addEventListener('keydown', dismissPreview, true)
})
onBeforeUnmount(() => {
  hidePreview()
  window.removeEventListener('resize', hidePreview)
  window.removeEventListener('scroll', hidePreview, true)
  window.removeEventListener('keydown', dismissPreview, true)
})
</script>

<template>
  <div class="story-prompt-editor">
    <div ref="editor" class="story-prompt-editor__input" role="textbox" :aria-label="label" aria-multiline="true" :aria-disabled="disabled" :contenteditable="!disabled" :data-placeholder="placeholder" spellcheck="false" @focus="focused = true" @blur="blur" @beforeinput="beforeInput" @input="input" @keydown="keydown" @keyup="event => { if (!['ArrowDown','ArrowUp','Enter','Escape'].includes(event.key)) refreshQuery() }" @pointerdown="hidePreview" @click="refreshQuery" @paste.prevent="insertText($event.clipboardData.getData('text/plain'))" @drop="preventImageDrop" @compositionstart="composing = true" @compositionend="composing = false; input()"></div>
    <div v-if="candidates.length" class="story-prompt-choices" role="listbox" aria-label="引用素材">
      <button v-for="(item, index) in candidates" :key="item.id" type="button" role="option" :aria-selected="index === selected" :class="{ active: index === selected }" @mousedown.prevent="selectReference(item)"><span>{{ item.kind }}</span><img v-if="item.url" :src="item.url" alt="" /><strong>{{ item.name }}</strong></button>
    </div>
    <Teleport to="body">
      <div v-if="preview" class="story-prompt-preview" :data-kind="preview.kind" :style="preview.style"
        @pointerenter="cancelPreviewClose" @pointerleave="schedulePreviewClose">
        <img v-if="preview.url" :key="preview.url" :src="preview.url" :alt="preview.name" @error="preview.url = ''" />
        <div class="story-prompt-preview__caption">
          <span>{{ referenceKinds[preview.kind] }}</span>
          <strong>{{ preview.name }}</strong>
          <small>{{ preview.bound ? '已关联本镜' : '未关联本镜' }}</small>
          <button v-if="preview.kind === '角' && preview.bound" class="story-prompt-preview__unlink" type="button"
            :aria-label="`取消关联${preview.name}`" title="取消关联角色" :disabled="disabled" @pointerdown.prevent @click="unlinkCharacter"><StoryCloseIcon /></button>
        </div>
      </div>
    </Teleport>
  </div>
</template>
