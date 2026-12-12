<script setup>
import { ref } from 'vue'
import { operators } from '../../desktop/stage/material.mjs'
const props = defineProps(['node'])
const emit = defineEmits(['change'])
const op = ref('noise')
const blend = (key) => key === 'mix' || key === 'multiply'
function add() {
  const list = (props.node.layers ??= [])
  if (list.length >= 12 || (blend(op.value) && list.length < 2)) return
  list.push({
    op: op.value,
    scale: 6,
    seed: 3,
    from: '#25323b',
    to: '#cda878',
    a: Math.max(0, list.length - 2),
    b: Math.max(0, list.length - 1),
    amount: 0.5,
  })
  emit('change', '添加材质节点')
}
</script>
<template>
  <details>
    <summary>材质节点</summary>
    <section v-for="(layer, i) in node.layers" class="s3-clip" :key="i">
      <div class="s3-row">
        <strong>{{ i + 1 }} · {{ operators[layer.op] }}</strong>
        <button
          v-if="i === node.layers.length - 1"
          @click="
            node.layers.pop();
            emit('change', '移除材质节点')
          "
        >
          移除
        </button>
      </div>
      <template v-if="blend(layer.op)">
        <div class="s3-pair">
          <label v-for="k in ['a', 'b']" :key="k"
            >{{ k.toUpperCase() }}
            <select v-model.number="layer[k]" @change="emit('change', '连接节点')">
              <option v-for="idx in i" :key="idx" :value="idx - 1">
                {{ idx }} · {{ operators[node.layers[idx - 1].op] }}
              </option>
            </select>
          </label>
        </div>
        <label
          >权重<input
            type="range"
            v-model.number="layer.amount"
            min="0"
            max="1"
            step=".01"
            @change="emit('change', '节点权重')"
        /></label>
      </template>
      <template v-else>
        <div class="s3-pair">
          <label>起色<input type="color" v-model="layer.from" @change="emit('change', '颜色')" /></label>
          <label>末色<input type="color" v-model="layer.to" @change="emit('change', '颜色')" /></label>
        </div>
        <label v-if="layer.op !== 'ramp'"
          >频率<input type="range" min="1" max="48" v-model.number="layer.scale" @change="emit('change', '纹理频率')"
        /></label>
        <label v-if="['marble', 'noise'].includes(layer.op)"
          >种子<input type="range" min="1" max="256" v-model.number="layer.seed" @change="emit('change', '纹理种子')"
        /></label>
      </template>
    </section>
    <div v-if="!(node.layers?.length >= 12)" class="s3-row">
      <select v-model="op" aria-label="材质节点类型">
        <option
          v-for="(name, key) in operators"
          :key="key"
          :value="key"
          :disabled="blend(key) && !(node.layers?.length >= 2)"
        >
          {{ name }}
        </option>
      </select>
      <button @click="add" :disabled="blend(op) && !(node.layers?.length >= 2)">＋ 节点</button>
    </div>
  </details>
</template>
