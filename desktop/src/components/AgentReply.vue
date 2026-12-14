<script>
import MarkdownIt from 'markdown-it'

// Conversation text can include copied web content. Keep it inert and never load remote images.
const markdown = new MarkdownIt({ html:false, breaks:true, linkify:false })
  .disable(['image', 'autolink', 'link'])
</script>

<script setup>
import { computed } from 'vue'
const props = defineProps({ text: { type:String, required:true } })
const html = computed(() => markdown.render(props.text))
</script>

<template>
  <div class="agent-reply" v-html="html"></div>
</template>
