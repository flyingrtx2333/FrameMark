<script setup>
defineProps({ compact: Boolean })
</script>

<template>
  <span class="brand-mark" :class="{ 'brand-mark--compact': compact }" aria-label="帧章 FrameMark">
    <img class="brand-mark__logo" src="/framemark-brand-mark.png" alt="" />
    <span>帧章</span>
  </span>
</template>
