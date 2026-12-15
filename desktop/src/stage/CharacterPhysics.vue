<script>
import { shallowRef } from 'vue'
// Session-only clipboard. Only an explicit paste changes the target shot.
const continuity = shallowRef()
</script>

<script setup>
import { computed, ref } from 'vue'
import SurfacePhysics from './SurfacePhysics.vue'
import { storyApi } from '@/api/story.js'
import { chainDefaults, chainLabels, motionDefaults } from '../../desktop/stage/rig-report.mjs'

const props = defineProps(['project', 'node', 'motionState', 'asset'])
const emit = defineEmits(['change', 'issue'])
const report = shallowRef()
const busy = ref(false), copied = ref(false)
const selected = ref(0)
const type = ref('hair')
const path = ref([])
const start = ref(''), end = ref('')
const binding = computed(() => props.node.secondary)
const active = computed(() => binding.value?.chains[selected.value])
const allBones = computed(() => Object.keys(report.value?.children || {}))
const names = computed(() => binding.value?.chains.flatMap(c=>c.bones) || [])
const legacy = computed(() => !!props.node.springs?.length)
const pasteable = computed(() => continuity.value?.asset === props.node.asset &&
  continuity.value.version===binding.value?.version &&
  JSON.stringify(continuity.value.state.bones) === JSON.stringify(names.value))
const parents = computed(() => new Map(Object.entries(report.value?.children || {}).flatMap(
  ([parent,children])=>children.map(child=>[child,parent]))))
function follows(bone, list) {
  for (let b=bone; b; b=parents.value.get(b)) if (list.includes(b)) return true
  return false
}
const anchors = computed(() => allBones.value.filter(b=>!follows(b,names.value)))
const roots = computed(() => anchors.value.filter(b=>report.value.children[b].length))
const next = computed(() => report.value?.children[path.value.at(-1)] || [])
const capacity = computed(() => names.value.length + path.value.length<=192 && (binding.value?.chains.length || 0)<64)
async function inspect() {
  busy.value=true
  try {
    report.value=await storyApi.stagePhysics(props.project,props.node.asset)
    selected.value=0
  } catch (error) {
    emit('issue',error.message)
  } finally { busy.value=false }
}
function change(label='角色物理') {
  if (props.node.surfacePhysics?.lockDynamics && !binding.value?.chains.some(c=>c.kind==='hair'))
    delete props.node.surfacePhysics.lockDynamics
  emit('change',label)
}
function useSuggested() {
  props.node.secondary=structuredClone(report.value.binding)
  if (props.node.actions?.some(c=>!c.asset && !c.map && report.value.keyedClips?.includes(c.clip)))
    props.node.secondary.version=3
  selected.value=0
  path.value=[]
  change('绑定角色物理')
}
function addChain() {
  const config=binding.value || motionDefaults()
  if (!capacity.value || path.value.length<2) return
  const blocked=[...config.colliders.flatMap(c=>[c.a,c.b]), ...names.value]
  if (blocked.some(b=>follows(b,path.value))) return emit('issue','骨链与碰撞体或现有骨链冲突')
  selected.value=config.chains.length
  config.chains.push(chainDefaults(type.value,path.value.slice(),report.value.height))
  delete config.entry
  props.node.secondary=config
  path.value=[]
  start.value=end.value=''
  change('添加骨链')
}
function removeChain() {
  const config=binding.value
  config.chains.splice(selected.value,1)
  delete config.entry
  if (!config.chains.length) delete props.node.secondary
  selected.value=0
  change('移除骨链')
}
function copyPose() {
  const state=props.motionState(props.node.id)
  if (!state) return emit('issue','当前帧没有模拟结果')
  continuity.value={asset:props.node.asset,version:binding.value.version,state}
  copied.value=true
}
function pastePose(reset) {
  if (reset) delete binding.value.entry
  else binding.value.entry=structuredClone(continuity.value.state)
  change('物理起始状态')
}
function addBody() {
  if (!anchors.value.includes(start.value) || !anchors.value.includes(end.value)) return
  binding.value.colliders.push({a:start.value,b:end.value,radius:.05})
  change('添加碰撞体')
}
</script>

<template>
  <details>
    <summary>角色物理{{ binding ? ' · ' + binding.chains.length + ' 条骨链' : '' }}</summary>
    <SurfacePhysics v-if="!node.color" :node="node" :asset="asset" :report="report" @change="change" />
    <button class="s3-wide" :disabled="busy" @click="inspect">{{ busy ? '检查中…' : '检查蒙皮与骨链' }}</button>
    <template v-if="report">
      <div>有权重骨骼 {{ report.weighted }} / {{ report.bones }} · 无权重顶点 {{ report.loose }}</div>
      <div v-for="(label,kind) in chainLabels" :key="kind">
        {{ label }} · {{ report.binding.chains.filter(c=>c.kind===kind).length }} 条
      </div>
      <div>候选碰撞体 · {{ report.binding.colliders.length }}</div>
      <div v-if="report.skipped.length">待检查 · {{ report.skipped.join('、') }}</div>
      <div v-for="s in report.surfaces" :key="s.slot">
        {{ s.name }} · {{ chainLabels[s.kind] }} {{ s.influence }}% · UV {{ Math.round(100*s.uv/s.triangles) }}%
      </div>
      <div v-if="legacy">已使用旧动力骨链</div>
      <button v-else-if="!binding && report.binding.chains.length" class="s3-wide" @click="useSuggested">应用建议绑定</button>
    </template>
    <template v-if="binding">
      <label>骨链解算<select v-model.number="binding.version" @change="delete binding.entry; copied=false; change('切换骨链解算')">
        <option :value="3">跟随原动作</option>
        <option :value="2">惯性</option>
        <option :value="1">经典</option>
      </select></label>
      <label>模拟强度<input type="range" min="0" max="1" step=".01" v-model.number="binding.mix" @change="change()" /></label>
      <label>约束迭代 {{ binding.iterations }}<input type="range" min="1" max="12" step="1" v-model.number="binding.iterations" @change="change()" /></label>
      <label>骨链互撞<input type="checkbox" v-model="binding.selfCollision" @change="change()" /></label>
      <div class="s3-row">
        <button :disabled="!binding.mix" @click="copyPose">{{ copied ? '已复制 · 更新' : '复制当前帧' }}</button>
        <button :disabled="!pasteable" @click="pastePose(false)">接到首帧</button>
        <button v-if="binding.entry" @click="pastePose(true)">重置</button>
      </div>
      <label>骨链<select v-model.number="selected">
        <option v-for="(c,i) in binding.chains" :key="c.bones[0]" :value="i">{{ chainLabels[c.kind] }} · {{ c.bones[0] }}</option>
      </select></label>
      <section class="s3-clip" v-if="active">
        <div>{{ active.bones.join(' → ') }}</div>
        <label v-for="[key,label,min,max,step] in [
          ['layer','内外层',0,7,1], ['radius','半径 m',.001,.25,.001], ['stiffness','回弹',.01,1,.01],
          ['damping','阻尼',0,1,.01], ['gravity','重力',0,30,.1], ['drag','迎风',0,5,.05]
        ]" :key="key">{{ label }} {{ Number(active[key].toFixed(3)) }}
          <input type="range" :min="min" :max="max" :step="step" v-model.number="active[key]" @change="change()" />
        </label>
        <label v-if="binding.version>=2 && active.kind==='cloth' && binding.selfCollision">
          层间摩擦 {{ active.friction ?? .3 }}
          <input type="range" min="0" max="1" step=".01" :value="active.friction ?? .3"
            @change="active.friction=Number($event.target.value); change()" />
        </label>
        <button @click="removeChain">移除骨链</button>
      </section>
      <details>
        <summary>身体碰撞 · {{ binding.colliders.length }}</summary>
        <section v-for="(body,i) in binding.colliders" :key="i" class="s3-clip">
          <div class="s3-row">{{ body.a }} → {{ body.b }}<button @click="binding.colliders.splice(i,1); change()">移除</button></div>
          <label>半径 {{ Math.round(body.radius*1000) }} mm<input type="range" min=".001" max="1" step=".001" v-model.number="body.radius" @change="change()" /></label>
        </section>
        <template v-if="report && binding.colliders.length<32">
          <label>起点<select v-model="start"><option v-for="b in anchors" :key="b">{{ b }}</option></select></label>
          <label>终点<select v-model="end"><option v-for="b in anchors" :key="b">{{ b }}</option></select></label>
          <button :disabled="!start || !end" @click="addBody">添加碰撞体</button>
        </template>
      </details>
      <button class="s3-wide" @click="delete node.secondary; change('移除角色物理')">移除角色物理</button>
    </template>
    <details v-if="report && roots.length && !legacy">
      <summary>手动绑定</summary>
      <label>类型<select v-model="type"><option v-for="(label,k) in chainLabels" :key="k" :value="k">{{ label }}</option></select></label>
      <label>根骨<select :value="path[0] || ''" @change="path=[$event.target.value]">
        <option value="" disabled>选择</option><option v-for="b in roots" :key="b">{{ b }}</option>
      </select></label>
      <div>{{ path.join(' → ') }}</div>
      <label v-if="next.length && path.length<16">子骨<select :key="path.length" @change="path.push($event.target.value)">
        <option value="" disabled selected>选择</option><option v-for="b in next" :key="b">{{ b }}</option>
      </select></label>
      <button v-if="path.length" @click="path.pop()">退一节</button>
      <button :disabled="path.length<2 || !capacity" @click="addChain">添加骨链</button>
    </details>
  </details>
</template>
