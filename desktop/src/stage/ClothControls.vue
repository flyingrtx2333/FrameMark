<script setup>
const props=defineProps(['finish'])
const emit=defineEmits(['change'])
function toggle() {
  if (props.finish.fabric) delete props.finish.fabric
  else props.finish.fabric={layer:0, mass:.24, bending:.5, friction:5, gap:.006, selfCollision:true, quality:8}
  emit('change')
}
function pin(event) {
  const name=event.target.value.trim()
  if (name) props.finish.fabric.pinBone=name
  else delete props.finish.fabric.pinBone
  emit('change')
}
</script>

<template>
  <label>分层碰撞<input type="checkbox" :checked="!!finish.fabric" @change="toggle" /></label>
  <section v-if="finish.fabric" class="s3-clip">
    <label>固定顶点组<input type="text" maxlength="256" :value="finish.fabric.pinBone" placeholder="顶部固定" @change="pin" /></label>
    <label>自碰撞<input type="checkbox" v-model="finish.fabric.selfCollision" @change="emit('change')" /></label>
    <label v-for="[key,title,min,max,step] in [
      ['layer','内外层',0,7,1], ['mass','顶点质量',.01,5,.01], ['bending','弯曲刚度',0,100,.1],
      ['friction','摩擦',0,80,.5], ['gap','间距 m',.001,.05,.001], ['quality','子步',3,24,1]
    ]" :key="key">{{ title }} {{ finish.fabric[key] }}
      <input type="range" v-model.number="finish.fabric[key]" :min="min" :max="max" :step="step" @change="emit('change')" />
    </label>
  </section>
</template>
