<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { promptMentionParts } from '../../desktop/prompt-mentions.mjs'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { hasShotImageMention, shotImageMentionNameFor, shotImageMentionRange } from '../../desktop/shot-image-mention.mjs'

const props = defineProps({ modelValue: { type: String, default: '' }, references: { type: Array, default: () => [] }, placeholder: String, label: { type: String, default: '分镜脚本' }, disabled: Boolean })
const emit = defineEmits(['update:modelValue', 'reference', 'unlink', 'paste-images'])
const editor = ref(null)
const query = ref(null)
const selected = ref(0)
const choices = ref(null)
const choicesId = useId()
const choiceId = index => `${choicesId}-option-${index}`
const choicesPosition = ref(null)
const preview = ref(null)
const dropCaret = ref(null)
const mentionDragType = 'application/x-framemark-prompt-mention'
let draggedMention = null
let previewCloseTimer
let composing = false
let focused = false
let lastInput = ''
let beforeOffset = 0
const undo = [], redo = []
const candidates = computed(() => query.value === null ? [] : props.references.filter(item => item.name?.includes(query.value)))
const visibleChoices = computed(() => candidates.value.length > 0 && choicesPosition.value !== null)
const referenceKinds = { '角': '角色', '景': '场景', '物': '道具', '图': '分镜图' }
const mentionParts = value => promptMentionParts(value, props.references, { markPlain: true, showRepeatedBoundCharacters: true })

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

function readText(root, isRoot = false) {
  let text = ''
  const children = [...root.childNodes]
  if (isRoot && children.length === 1 && children[0].nodeName === 'BR' && !children[0].dataset?.terminalBreak) return ''
  for (const [index, node] of children.entries()) {
    if (node.nodeType === Node.TEXT_NODE) {
      const previous = children[index - 1]
      if (index && ['DIV', 'P'].includes(previous?.nodeName) && !text.endsWith('\n')) text += '\n'
      text += node.textContent
      continue
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue
    if (node.dataset?.terminalBreak && index === children.length - 1) continue
    if (node.dataset.value !== undefined && node.classList.contains('story-prompt-mention')) {
      const previous = children[index - 1]
      if (index && ['DIV', 'P'].includes(previous?.nodeName) && !text.endsWith('\n')) text += '\n'
      text += node.dataset.value
      continue
    }
    if (node.nodeName === 'BR') { text += '\n'; continue }
    const block = ['DIV', 'P'].includes(node.nodeName)
    const previous = children[index - 1]
    if (block && index && (['DIV', 'P'].includes(previous?.nodeName) || !text.endsWith('\n'))) text += '\n'
    // A browser-created empty block (<div/p><br></div/p>) holds an empty line, not an extra newline.
    const emptyBlock = block && node.childNodes.length === 1 && node.firstChild.nodeName === 'BR'
    if (emptyBlock) {
      if (index === 0 && (!isRoot || children.length > 1) && !['DIV', 'P'].includes(children[1]?.nodeName)) text += '\n'
    } else {
      text += readText(node)
    }
  }
  return text
}

function makeMentionChip(part) {
  const chip = document.createElement('span')
  chip.className = 'story-prompt-mention'
  chip.dataset.kind = part.reference.kind
  chip.dataset.bound = String(Boolean(part.reference.bound))
  if (part.repeated) chip.classList.add('story-prompt-mention--repeated')
  chip.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse' && !event.buttons && !draggedMention) showPreview(chip, part.reference)
  })
  chip.addEventListener('pointerleave', schedulePreviewClose)
  if (part.explicit) {
    chip.contentEditable = 'false'
    chip.dataset.value = part.text
    if (part.reference.kind === '图') {
      chip.draggable = true
      chip.title = '拖动调整参考分镜图位置'
    }
  }
  if (part.reference.bound && part.reference.url && !part.repeated) {
    const image = document.createElement('img')
    image.src = part.reference.url
    image.alt = ''
    image.draggable = false
    image.contentEditable = 'false'
    chip.append(image)
  }
  if (!part.explicit && part.reference.bound && part.reference.kind === '角') {
    const marker = document.createElement('span')
    marker.className = 'story-prompt-mention__at'
    marker.contentEditable = 'false'
    marker.setAttribute('aria-hidden', 'true')
    chip.append(marker)
  }
  chip.append(document.createTextNode(part.reference.label || part.text))
  return chip
}

function render(value = props.modelValue) {
  if (!editor.value || composing) return
  hidePreview()
  if (!value) {
    editor.value.replaceChildren()
    lastInput = ''
    return
  }
  const fragment = document.createDocumentFragment()
  let line = document.createElement('div')
  const flushLine = () => {
    if (!line.childNodes.length) line.append(document.createElement('br'))
    fragment.append(line)
    line = document.createElement('div')
  }
  for (const part of mentionParts(value)) {
    if (part.reference) {
      line.append(makeMentionChip(part))
      continue
    }
    const segments = part.text.split('\n')
    for (const [index, segment] of segments.entries()) {
      if (index > 0) flushLine()
      if (segment) line.append(document.createTextNode(segment))
    }
  }
  flushLine()
  editor.value.replaceChildren(fragment)
  lastInput = value
}

function textOffset(node, offset) {
  if (!node || !editor.value?.contains(node)) return null
  const range = document.createRange()
  range.setStart(editor.value, 0)
  range.setEnd(node, offset)
  return readText(range.cloneContents()).length
}

function caretOffset() {
  const selection = window.getSelection()
  return textOffset(selection?.anchorNode, selection?.anchorOffset)
}

function positionChoices() {
  const selection = window.getSelection()
  const field = editor.value
  const menu = choices.value
  if (!menu || !field || !selection?.rangeCount || !field.contains(selection.focusNode)) {
    choicesPosition.value = null
    return
  }
  const range = selection.getRangeAt(0).cloneRange()
  range.collapse(false)
  const caret = range.getBoundingClientRect()
  const bounds = field.getBoundingClientRect()
  if (!caret.height || caret.bottom <= Math.max(0, bounds.top)
    || caret.top >= Math.min(window.innerHeight, bounds.bottom)) {
    choicesPosition.value = null
    return
  }
  const gap = 6
  const margin = 8
  const width = Math.min(280, bounds.width, window.innerWidth - margin * 2)
  const height = Math.min(260, menu.scrollHeight + menu.offsetHeight - menu.clientHeight)
  const below = window.innerHeight - caret.bottom - gap - margin
  const above = caret.top - gap - margin
  const flip = below < height && above > below
  choicesPosition.value = {
    width: `${width}px`,
    left: `${Math.max(margin, Math.min(caret.left, window.innerWidth - width - margin))}px`,
    maxHeight: `${Math.max(0, Math.min(260, flip ? above : below))}px`,
    ...(flip ? { bottom: `${window.innerHeight - caret.top + gap}px` } : { top: `${caret.bottom + gap}px` }),
  }
}

function revealSelectedChoice() {
  const menu = choices.value
  const option = menu?.children[selected.value]
  if (!option) return
  const top = option.offsetTop
  const bottom = top + option.offsetHeight
  if (top < menu.scrollTop) menu.scrollTop = top
  else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight
}

function onViewportChange(event) {
  if (event.target === choices.value) return
  hidePreview()
  positionChoices()
}

function refreshQuery() {
  const selection = window.getSelection()
  const node = selection?.anchorNode
  if (!node || !editor.value?.contains(node) || node.nodeType !== Node.TEXT_NODE || node.parentElement?.closest?.('[contenteditable="false"]')) {
    query.value = null
    selected.value = 0
    return
  }
  const match = node.textContent.slice(0, selection.anchorOffset).match(/@([^@\s，。；：、！？]{0,30})$/u)
  const nextQuery = match ? match[1] : null
  if (nextQuery !== query.value) {
    query.value = nextQuery
    selected.value = 0
    if (choices.value) choices.value.scrollTop = 0
  }
  if (match) nextTick(positionChoices)
}

function onEditorClick(event) {
  if (props.disabled) return
  const chip = event.target?.closest?.('.story-prompt-mention[contenteditable="false"]')
  if (chip && editor.value?.contains(chip)) {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed) {
      const rect = chip.getBoundingClientRect()
      const range = document.createRange()
      if (event.clientX <= rect.left + rect.width * 0.35) range.setStartBefore(chip)
      else range.setStartAfter(chip)
      range.collapse(true)
      editor.value.focus({ preventScroll: true })
      selectCaret(range)
    }
  }
  refreshQuery()
}

function caretRange(offset) {
  const range = document.createRange()
  let remaining = Math.max(0, offset)
  const children = [...editor.value.childNodes]
  if (!children.length) {
    range.setStart(editor.value, 0)
    range.collapse(true)
    return range
  }
  const placeInNodes = (nodes, container) => {
    if (container && nodes.length === 1 && nodes[0].nodeName === 'BR') {
      if (remaining === 0) {
        range.setStart(container, 0)
        range.collapse(true)
        return true
      }
      return false
    }
    for (const node of nodes) {
      const isText = node.nodeType === Node.TEXT_NODE
      const editableMention = !isText && node.classList?.contains('story-prompt-mention') && node.dataset.value === undefined
      const length = isText || editableMention ? node.textContent.length : node.dataset?.value?.length || 0
      if (remaining <= length) {
        if (isText || editableMention) range.setStart(isText ? node : node.lastChild, remaining)
        else if (remaining === 0 && length) range.setStartBefore(node)
        else range.setStartAfter(node)
        range.collapse(true)
        return true
      }
      remaining -= length
    }
    return false
  }
  for (const [index, node] of children.entries()) {
    if (node.nodeName === 'DIV' || node.nodeName === 'P') {
      if (index > 0) {
        if (remaining === 0) break
        remaining -= 1
      }
      if (placeInNodes([...node.childNodes], node)) return range
    } else if (placeInNodes([node])) {
      return range
    }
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

function updateValue(next, previousOffset) {
  if (next !== lastInput) { undo.push({ value:lastInput, offset:previousOffset }); if (undo.length > 100) undo.shift(); redo.length = 0 }
  lastInput = next
  emit('update:modelValue', next)
}

function needsRender(next = lastInput) {
  const expected = query.value === null ? mentionParts(next).filter(part => part.reference).map(part => part.text) : null
  const displayed = [...editor.value.querySelectorAll('.story-prompt-mention')].map(chip => chip.dataset.value ?? chip.textContent)
  const needsMentions = expected && (expected.length !== displayed.length || expected.some((text, index) => text !== displayed[index]))
  const hasInvalidStructure = next === ''
    ? editor.value.childNodes.length > 0
    : [...editor.value.childNodes].some(node => node.nodeName !== 'DIV')
      || Boolean(editor.value.querySelector(':scope > div div, :scope > div p, :scope > div > br:not(:only-child)'))
  return Boolean(needsMentions || hasInvalidStructure)
}

function input(event) {
  if (event?.inputType && ['insertFromDictation', 'insertReplacementText', 'insertFromPaste'].includes(event.inputType)) {
    composing = false
  } else if (event && event.isComposing === false) {
    composing = false
  }
  if (composing) return
  const offset = caretOffset()
  const next = readText(editor.value, true)
  updateValue(next, beforeOffset)
  refreshQuery()
  if (needsRender(next)) {
    nextTick(() => {
      if (!composing) {
        const shouldRestore = focused || editor.value?.contains(document.activeElement)
        render()
        if (shouldRestore) restoreCaret(offset ?? lastInput.length)
        refreshQuery()
      }
    })
  }
}

function endComposition(event) {
  composing = false
  input(event)
}

function selectionOffsets() {
  const selection = window.getSelection()
  if (!selection?.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (!editor.value?.contains(range.startContainer) || !editor.value?.contains(range.endContainer)) return null
  const start = textOffset(range.startContainer, range.startOffset)
  const end = range.collapsed ? start : textOffset(range.endContainer, range.endOffset)
  if (start === null || end === null) return null
  return { start, end }
}

function replaceSelection(text) {
  const current = readText(editor.value, true)
  const range = selectionOffsets() || { start: current.length, end: current.length }
  const next = current.slice(0, range.start) + text + current.slice(range.end)
  updateValue(next, range.start)
  render(next)
  if (focused || editor.value?.contains(document.activeElement)) restoreCaret(range.start + text.length)
  refreshQuery()
}

function paste(event) {
  const data = event.clipboardData
  if (!data || props.disabled) return
  // Clipboard files must be captured synchronously. Some apps also include an image URL as text.
  const files = Array.from(data.files || [])
  if (!files.length) {
    for (const item of data.items || []) {
      const file = item.kind === 'file' && item.getAsFile()
      if (file) files.push(file)
    }
  }
  if (!files.length) {
    const text = data.getData('text/plain')
    if (text) replaceSelection(text)
    return
  }
  let offset = selectionOffsets()?.start ?? lastInput.length
  let snapshot = lastInput
  query.value = null
  // If editing continued during upload, let the parent use its normal reference placement.
  function insert(number, text) {
    if (!editor.value || document.activeElement !== editor.value || composing || text !== snapshot || lastInput !== snapshot) return false
    const token = `@${shotImageMentionNameFor(number)} `
    const next = text.slice(0, offset) + token + text.slice(offset)
    if (!hasShotImageMention(next, number)) return false
    updateValue(next, offset)
    snapshot = next
    offset += token.length
    nextTick(() => {
      if (editor.value && document.activeElement === editor.value && !composing && lastInput === next) {
        render(next)
        restoreCaret(offset)
      }
    })
    return true
  }
  emit('paste-images', { files, insert })
}

function copyPrompt(event) {
  const selection = window.getSelection()
  if (!event.clipboardData || selection?.isCollapsed || !selectionOffsets()) return
  event.clipboardData.setData('text/plain', readText(selection.getRangeAt(0).cloneContents()))
  event.preventDefault()
}

function insertText(text) {
  if (text.includes('\n')) {
    replaceSelection(text)
    return
  }
  // Insert inline text directly; multiline text uses deterministic line blocks.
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
function beginMentionDrag(event) {
  const chip = event.target.closest?.('.story-prompt-mention[draggable="true"]')
  if (!chip || !event.dataTransfer) return
  if (props.disabled || composing) {
    event.preventDefault()
    return
  }
  const range = document.createRange()
  range.setEndBefore(chip)
  const offset = textOffset(range.endContainer, range.endOffset)
  if (offset === null) return
  draggedMention = { offset, text: chip.dataset.value, source: readText(editor.value, true) }
  event.dataTransfer.setData(mentionDragType, draggedMention.text)
  event.dataTransfer.effectAllowed = 'move'
  query.value = null
  hidePreview()
}

function endMentionDrag() {
  draggedMention = null
  dropCaret.value = null
}

function planMentionDrop(event) {
  const { offset: origin, text, source } = draggedMention
  const field = editor.value
  if (props.disabled || composing || source !== readText(field, true)) return null

  const range = document.caretRangeFromPoint(event.clientX, event.clientY)
  if (!range || !field.contains(range.startContainer)) return null
  const targetChip = event.target.closest?.('.story-prompt-mention[data-value]')
  const chipBounds = targetChip?.getBoundingClientRect()
  const afterChip = chipBounds && event.clientX >= chipBounds.left + chipBounds.width / 2
  if (chipBounds) {
    if (afterChip) range.setStartAfter(targetChip)
    else range.setStartBefore(targetChip)
  }
  const target = textOffset(range.startContainer, range.startOffset)
  if (target === null || (target >= origin && target <= origin + text.length)) return null
  const { start, end } = shotImageMentionRange(source, origin, text)
  const without = source.slice(0, start) + source.slice(end)
  const index = target <= start ? target : Math.max(start, target - (end - start))
  const value = without.slice(0, index) + text + without.slice(index)

  // The prompt parser treats text inside dialogue quotes as literal text.
  let offset = 0
  const keepsReference = mentionParts(value).some(part => {
    const matches = offset === index && part.explicit && part.reference?.kind === '图'
    offset += part.text.length
    return matches
  })
  if (!keepsReference || value === source) return null
  const bounds = chipBounds || range.getBoundingClientRect()
  return { value, caret: index + text.length, bounds, x: afterChip ? bounds.right : bounds.left }
}

function hoverMentionDrop(event) {
  if (!draggedMention || !event.dataTransfer?.types.includes(mentionDragType)) return
  event.preventDefault()
  event.stopPropagation()
  const plan = planMentionDrop(event)
  event.dataTransfer.dropEffect = plan ? 'move' : 'none'
  const container = editor.value.parentElement.getBoundingClientRect()
  dropCaret.value = plan?.bounds.height ? {
    left: `${plan.x - container.left}px`, top: `${plan.bounds.top - container.top}px`, height: `${plan.bounds.height}px`,
  } : null
}

function leaveMentionDrop(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) dropCaret.value = null
}

function drop(event) {
  const data = event.dataTransfer
  if (data?.types.includes(mentionDragType)) {
    event.preventDefault()
    event.stopPropagation()
    if (!draggedMention) return
    const plan = planMentionDrop(event)
    const originalOffset = draggedMention.offset
    endMentionDrag()
    if (!plan) return
    editor.value.focus({ preventScroll: true })
    updateValue(plan.value, originalOffset)
    nextTick(() => { render(); restoreCaret(plan.caret) })
    return
  }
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
  } else if (event.key === 'Enter') { event.preventDefault(); replaceSelection('\n') }
}

function blur() {
  focused = false
  composing = false
  const shouldRender = Boolean(editor.value && (query.value !== null || needsRender(lastInput)))
  query.value = null
  if (!draggedMention && shouldRender) nextTick(render)
}
watch(() => props.modelValue, value => { if (!focused || value !== lastInput) { if (focused && value !== lastInput) { undo.push({value:lastInput,offset:caretOffset() ?? lastInput.length}); redo.length = 0 } render() } })
watch(() => props.references, () => { if (!focused) render() }, { deep: true })
watch(candidates, items => {
  if (selected.value >= items.length) selected.value = 0
  positionChoices()
}, { flush: 'post' })
watch(selected, revealSelectedChoice, { flush: 'post' })
watch(() => JSON.stringify(props.references.filter(item => item.bound).map(item => [item.id, item.label])), () => {
  if (focused && !composing && query.value === null) {
    const offset = caretOffset()
    render()
    if (offset !== null) restoreCaret(offset)
  }
})
onMounted(() => {
  render()
  window.addEventListener('resize', onViewportChange)
  window.addEventListener('scroll', onViewportChange, true)
  window.addEventListener('keydown', dismissPreview, true)
})
onBeforeUnmount(() => {
  hidePreview()
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('scroll', onViewportChange, true)
  window.removeEventListener('keydown', dismissPreview, true)
})
</script>

<template>
  <div class="story-prompt-editor">
    <div ref="editor" class="story-prompt-editor__input" role="textbox" :aria-label="label" aria-multiline="true" :aria-disabled="disabled" :contenteditable="!disabled" :tabindex="disabled ? -1 : 0" :data-placeholder="placeholder" spellcheck="false"
      aria-autocomplete="list" :aria-controls="visibleChoices ? choicesId : undefined" :aria-activedescendant="visibleChoices ? choiceId(selected) : undefined"
      @focus="focused = true" @blur="blur" @beforeinput="beforeInput" @input="input" @keydown="keydown" @keyup="event => { if (!['ArrowDown','ArrowUp','Enter','Escape'].includes(event.key)) refreshQuery() }"
      @pointerdown="hidePreview" @click="onEditorClick" @paste.prevent="paste" @copy="copyPrompt"
      @dragstart="beginMentionDrag" @dragend="endMentionDrag" @dragover="hoverMentionDrop" @dragleave="leaveMentionDrop" @drop="drop"
      @compositionstart="composing = true" @compositionend="endComposition"></div>
    <i v-if="dropCaret" class="story-prompt-drop-caret" :style="dropCaret" aria-hidden="true"></i>
    <Teleport to="body">
      <div v-if="candidates.length" :id="choicesId" ref="choices" class="story-prompt-choices" role="listbox" aria-label="引用素材" :style="choicesPosition || { visibility: 'hidden' }">
        <button v-for="(item, index) in candidates" :id="choiceId(index)" :key="item.name" type="button" role="option" tabindex="-1"
          :aria-selected="index === selected" @mousedown.prevent="selectReference(item)"><span>{{ item.kind }}</span><img v-if="item.url" :src="item.url" alt="" /><strong>{{ item.name }}</strong></button>
      </div>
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
