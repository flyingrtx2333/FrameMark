<script setup>
defineProps({ placeholder: { type: Object, required: true } })
</script>

<template>
  <div class="film-shot-prompt">
    <div class="film-shot-prompt-body">
      <strong>{{ placeholder.name }}</strong>
      <p tabindex="0" aria-label="分镜提示词">{{ placeholder.prompt }}</p>
    </div>
  </div>
</template>
