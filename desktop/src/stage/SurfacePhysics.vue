<script setup>
import { computed, ref, watch } from 'vue'
import { surfaceRoles, surfaceDefaults, drapeDefaults, layerDefaults, lockDefaults, hasFibreSource, validAssignment } from '../../desktop/stage/surface-physics.mjs'

const props=defineProps(['node','asset','report'])
const emit=defineEmits(['change'])
const draft=ref()
const slots=computed(()=>props.asset.materials || [])
const pinBones=computed(()=>draft.value?.drape?.pinBones || [])
function togglePin(name) {
  const pins=pinBones.value
  const next=pins.includes(name) ? pins.filter(n=>n!==name) : [...pins,name]
  if (next.length) draft.value.drape.pinBones=next
  else delete draft.value.drape.pinBones
}
const roleOf=i=>Object.keys(surfaceRoles).find(key=>draft.value[key].includes(i)) ||
  ['follow','anchors'].find(key=>draft.value.drape?.[key]?.includes(i)) || ''
const selected=computed(()=>slots.value.map((_,i)=>roleOf(i)))
const weightedHair=computed(()=>(props.report?.surfaces || []).filter(s=>
  s.kind==='hair' && s.influence>0 && slots.value[s.slot] && !selected.value[s.slot]))
function suggestHair() {
  for (const s of weightedHair.value) assign(s.slot,'hair')
}
const hasLocks=computed(()=>props.node.secondary?.chains.some(c=>c.kind==='hair'))
watch(hasLocks,available=>{ if (!available) delete draft.value.lockDynamics })
const hasCurves=computed(()=>hasFibreSource(draft.value,props.node.finishes))
watch(()=>draft.value?.fibreDynamics,v=>{ if (!v) delete draft.value.fibreCollision })
const duplicate=computed(()=>draft.value.drape && props.node.finishes?.some(f=>f.simulate &&
  (draft.value.cloth.includes(f.slot) || draft.value.drape.follow.includes(f.slot) || draft.value.drape.anchors?.includes(f.slot))))
function reset() {
  draft.value=JSON.parse(JSON.stringify(props.node.surfacePhysics || surfaceDefaults(props.node)))
  if (draft.value.drape) draft.value.drape.anchors ??= []
}
watch(()=>[props.node,props.node.surfacePhysics],reset,{immediate:true})
function assign(i,role) {
  const prior=roleOf(i)
  const target=key=>['follow','anchors'].includes(key) ? draft.value.drape : draft.value
  if (prior) target(prior)[prior]=target(prior)[prior].filter(n=>n!==i)
  if (role) target(role)[role].push(i)
  if (!draft.value.cloth.length) delete draft.value.drape
  if (!draft.value.hair.length) delete draft.value.lockDynamics
  if (!hasCurves.value) delete draft.value.fibreDynamics
  if (!draft.value.skin.length || !draft.value.cloth.length) delete draft.value.handLimit
}
function toggle(target,key,defaults) {
  if (target[key]) delete target[key]
  else target[key]=defaults()
}
function save(remove) {
  if (remove) delete props.node.surfacePhysics
  else props.node.surfacePhysics=JSON.parse(JSON.stringify(draft.value))
  emit('change',remove?'关闭表面物理':'离线表面物理')
}
</script>

<template>
  <details v-if="slots.length">
    <summary>离线表面物理{{ node.surfacePhysics ? ' · 已启用' : '' }}</summary>
    <details>
      <summary>作用区域 · {{ selected.filter(Boolean).length }} 个槽</summary>
      <button v-if="weightedHair.length" class="s3-wide" @click="suggestHair">选中蒙皮发束 · {{ weightedHair.length }}</button>
      <label v-for="(name,i) in slots" :key="i">
        {{ name }}
        <select :value="selected[i]" :disabled="asset.surfaces?.[i]?.used===false" @change="assign(i,$event.target.value)">
          <option value="">无</option>
          <option v-for="(label,key) in surfaceRoles" :key="key" :value="key">{{ label }}</option>
          <option v-if="draft.drape" value="follow">跟随衣料</option>
          <option v-if="draft.drape" value="anchors">固定衬层</option>
        </select>
      </label>
    </details>
    <template v-if="draft.skin.length">
      <label>留隙 {{ draft.gap }} mm<input type="range" min=".1" max="6" step=".1" v-model.number="draft.gap" /></label>
      <label>全效范围 {{ draft.reach }} mm<input type="range" min="2" max="60" step="1" v-model.number="draft.reach" /></label>
      <label v-if="draft.hair.length && hasLocks">柔性发束与互撞
        <input type="checkbox" :checked="!!draft.lockDynamics" @change="toggle(draft,'lockDynamics',lockDefaults)" />
      </label>
      <template v-if="draft.lockDynamics">
        <label v-for="[key,label,lo,hi,step] in [
          ['strength','柔性',.01,1,.01], ['flex','发梢回弹',0,1,.01], ['twist','发束扭转',0,1,.01],
          ['layers','束内回摆',0,1,.01], ['gap','束间留隙 mm',0,8,.1], ['friction','发束摩擦',0,1,.01]
        ]" :key="key">{{ label }} {{ draft.lockDynamics[key] ?? 0 }}
          <input type="range" :min="lo" :max="hi" :step="step" :value="draft.lockDynamics[key] ?? 0" @input="draft.lockDynamics[key]=+$event.target.value" />
        </label>
      </template>
      <label v-if="draft.hair.length">独立发丝避让<input type="checkbox" v-model="draft.strands" /></label>
      <label v-if="hasCurves">发丝惯性 {{ Math.round((draft.fibreDynamics || 0)*100) }}%
        <input type="range" min="0" max="1" step=".01" :value="draft.fibreDynamics || 0"
          @input="draft.fibreDynamics=Number($event.target.value)" />
      </label>
      <label v-if="draft.fibreDynamics && hasCurves">独立发丝互撞
        <input type="checkbox" v-model="draft.fibreCollision" />
      </label>
      <div v-if="draft.hair.length && (draft.strands || draft.fibreDynamics) && !hasCurves">当前无独立发丝
        <button v-if="draft.fibreDynamics" @click="delete draft.fibreDynamics">关闭惯性</button>
      </div>
    </template>
    <template v-if="draft.cloth.length">
      <label>服装网格解算<input type="checkbox" :checked="!!draft.drape" @change="toggle(draft,'drape',drapeDefaults)" /></label>
      <template v-if="draft.drape">
        <div v-if="duplicate">衣料槽已启用离线布料</div>
        <label v-if="asset.joints?.length">贴身固定
          <select value="" :disabled="pinBones.length>=192" @change="togglePin($event.target.value); $event.target.value=''">
            <option value="" disabled>添加骨骼</option>
            <option v-for="name in asset.joints" :key="name" :disabled="pinBones.includes(name)" :value="name">{{ name }}</option>
          </select>
        </label>
        <button v-for="name in pinBones" :key="name" :aria-label="'移除固定骨骼 '+name" @click="togglePin(name)">{{ name }} ×</button>
        <label>层间与自碰撞<input type="checkbox" :checked="!!draft.drape.selfCollision"
          @change="toggle(draft.drape,'selfCollision',layerDefaults)" /></label>
        <template v-if="draft.drape.selfCollision">
          <label>碰撞厚度 {{ draft.drape.selfCollision.thickness }} mm
            <input type="range" min=".1" max="6" step=".1" v-model.number="draft.drape.selfCollision.thickness" />
          </label>
          <label>布面摩擦 {{ draft.drape.selfCollision.friction }}
            <input type="range" min="0" max="1" step=".01" v-model.number="draft.drape.selfCollision.friction" />
          </label>
        </template>
        <label v-for="[key,label,lo,hi,step] in [
          ['pin','顶部固定比例',.01,.9,.01], ['travel','最大偏移 mm',1,120,1],
          ['bend','抗弯',0,1,.01], ['damping','阻尼',0,1,.01], ['drag','迎风',0,3,.01],
          ['quality','约束迭代',2,16,1]
        ]" :key="key">{{ label }} {{ draft.drape[key] }}
          <input type="range" :min="lo" :max="hi" :step="step" v-model.number="draft.drape[key]" />
        </label>
      </template>
      <label v-if="draft.skin.length">手臂避让上限 {{ draft.handLimit || 0 }}°
        <input type="range" min="0" max="20" step=".5" :value="draft.handLimit || 0" @change="draft.handLimit=Number($event.target.value)" />
      </label>
      <div v-if="draft.handLimit && report && !report.arms?.length">未识别手臂骨骼</div>
      <label>动态褶皱 {{ Math.round(draft.wrinkle*100) }}%<input type="range" min="0" max="1" step=".05" v-model.number="draft.wrinkle" /></label>
      <label v-if="draft.wrinkle">褶距 {{ draft.wavelength }} mm<input type="range" min="4" max="80" step="1" v-model.number="draft.wavelength" /></label>
    </template>
    <div v-if="draft.gap>=draft.reach">留隙应小于校正范围</div>
    <div v-else-if="draft.hair.length && !draft.skin.length">缺少身体表面</div>
    <div class="s3-row">
      <button :disabled="!validAssignment(draft,node.finishes)" @click="save(false)">应用</button>
      <button @click="reset">还原</button>
      <button v-if="node.surfacePhysics" @click="save(true)">关闭</button>
    </div>
  </details>
</template>
