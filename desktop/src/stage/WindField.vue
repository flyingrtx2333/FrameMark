<script setup>
const props=defineProps(['shot'])
const emit=defineEmits(['change'])
function toggle() {
  if (props.shot.windField) delete props.shot.windField
  else props.shot.windField={velocity:[2,0,0],gust:.35,frequency:.45,phase:0}
  emit('change','场景风')
}
</script>

<template>
  <details>
    <summary>场景风</summary>
    <label>启用<input type="checkbox" :checked="!!shot.windField" @change="toggle" /></label>
    <template v-if="shot.windField">
      <label v-for="(axis,i) in ['X','Y','Z']" :key="axis">{{ axis }} · {{ shot.windField.velocity[i] }} m/s
        <input type="range" min="-30" max="30" step=".1" v-model.number="shot.windField.velocity[i]" @change="emit('change','风速')" />
      </label>
      <label v-for="[key,label,min,max,step] in [['gust','阵风',0,1,.01],['frequency','频率 Hz',0,5,.01],['phase','相位 s',-3600,3600,.01]]" :key="key">
        {{ label }}<input type="number" :min="min" :max="max" :step="step" :value="shot.windField[key]"
          @change="shot.windField[key]=Math.max(min,Math.min(max,Number($event.target.value))); emit('change','阵风')" />
      </label>
    </template>
  </details>
</template>
