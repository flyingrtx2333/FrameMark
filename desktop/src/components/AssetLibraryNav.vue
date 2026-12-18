<script setup>
import { useRoute } from 'vue-router'
const route=useRoute()
</script>
<template><nav class="story-asset-types" aria-label="资产类型"><RouterLink v-for="item in [{name:'characters',label:'角色'},{name:'scenes',label:'场景'},{name:'frames',label:'分镜图'},{name:'styles',label:'风格'},{name:'music',label:'配乐'},{name:'sounds',label:'音效'},{name:'speakers',label:'声线'}]" :key="item.name" :to="{name:item.name,query:{...(route.query.project?{project:route.query.project}:{}),...(route.query.scope?{scope:route.query.scope}:{})}}" :class="{active:route.name===item.name}" :aria-current="route.name===item.name?'page':undefined">{{ item.label }}</RouterLink></nav></template>
