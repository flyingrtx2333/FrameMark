<script setup>
// Isolate the hierarchy from the playhead and frame statistics. Only scene
// edits, selection and search results should patch these rows.
defineProps(['sceneTree', 'selected'])
const emit = defineEmits(['select', 'fit', 'change'])
function toggle(node, prop, label) {
  node[prop] = !node[prop]
  emit('change', label)
}
</script>

<template>
  <nav class="s3-list">
    <div
      class="s3-row s3-item"
      v-for="{ n, depth } in sceneTree"
      :key="n.id"
      :class="{ picked: selected.includes(n.id) }"
      :style="{ paddingLeft: 6 + depth * 10 + 'px' }"
    >
      <button
        @click="emit('select', n.id, $event.metaKey || $event.ctrlKey || $event.shiftKey)"
        @dblclick="emit('fit', n.id)"
        :title="n.name"
      >
        <span :class="n.kind">{{
          n.kind === 'camera'
            ? '◩'
            : n.kind === 'group'
              ? '▾'
              : n.power != null
                ? '☼'
                : n.kind === 'particles'
                  ? '✧'
                  : '⬡'
        }}</span>
        {{ n.name }}
      </button>
      <button
        @click="toggle(n, 'locked', '锁定')"
        :title="n.locked ? '解锁' : '锁定'"
        :class="{ on: n.locked }"
      >
        {{ n.locked ? '▣' : '▫' }}
      </button>
      <button
        v-if="n.kind !== 'camera'"
        :title="n.hidden ? '显示' : '隐藏'"
        @click="toggle(n, 'hidden', '可见性')"
      >
        {{ n.hidden ? '○' : '◉' }}
      </button>
    </div>
  </nav>
</template>
