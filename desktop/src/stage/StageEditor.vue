<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { storyApi as api } from '@/api/story.js'
import { shotNumbers } from '../../desktop/shot-numbers.mjs'
import {
  at,
  kinds,
  upsertKey,
  object3d,
  blankShot,
  frames,
  renderProfiles,
  cameraAt,
  scatter,
  instantiate,
  subtree,
} from '../../desktop/stage/timeline.mjs'
import { mixedAudio } from '../../desktop/film-tracks.mjs'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import StageTree from './StageTree.vue'
import StageInspector from './StageInspector.vue'
import MasterPanel from './MasterPanel.vue'
import { rates, views, passes as passOptions, estimateBytes, frameCount } from '../../desktop/stage/delivery.mjs'
import StageTimeline from './StageTimeline.vue'
import { viewport } from './viewport.js'

const props = defineProps(['episode', 'selected', 'film'])
const emit = defineEmits(['select', 'reload', 'step'])
const router = useRouter()
const eid = props.episode.id,
  pid = props.episode.project_id
const shots = computed(() => props.episode.segments)
const labels = computed(() => shotNumbers(shots.value))
const aspect = computed(
  () => ({ '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1 })[props.episode.project.aspect_ratio] || 16 / 9,
)
const sid = ref(shots.value.find((s) => s.id === props.selected)?.id || shots.value[0]?.id)
const index = computed(() => shots.value.findIndex((s) => s.id === sid.value))
const total = computed(() => frames(shots.value[index.value] || {}))
const canvas = ref(),
  shell = ref(),
  fileInput = ref()
const doc = shallowRef(),
  shot = ref(),
  assets = ref([]),
  info = shallowRef({}),
  selected = ref([]),
  frame = ref(0),
  playing = ref(false)
const node = computed(() => shot.value?.nodes.find((n) => n.id === selected.value.at(-1)))
const pose = computed(() => node.value && at(node.value, frame.value))
const animated = [
  'p',
  's',
  'r',
  'target',
  'offset',
  'focusOffset',
  'lens',
  'focus',
  'aperture',
  'power',
  'glow',
  'metal',
  'rough',
  'opacity',
  'size',
  'angle',
]
const selectedKey = ref('smooth'),
  auto = ref(false),
  continuous = ref(false),
  guides = ref(false)
const saving = ref(false),
  dirty = ref(false),
  loading = ref(false),
  streaming = ref(''),
  error = ref(''),
  notice = ref('')
const history = ref([]),
  jobs = ref([]),
  dialog = ref(''),
  result = ref(null),
  batchStart = ref(0),
  batchEnd = ref(0)
const settings = reactive({
  height: 1080,
  profile: 'standard',
  backend: 'cycles',
  rate: '30',
  view: 'AgX',
  master: false,
  passes: ['geometry', 'matte', 'light'],
  samples: renderProfiles.standard.samples,
  device: 'auto',
  adopt: true,
  scope: 'shot',
})
const showStats = ref(false),
  skipped = ref(0),
  stats = shallowRef(),
  liveFocus = ref()
const prefs = reactive({
  bones: false,
  pin: -1,
  mode: 'perspective',
  gizmo: 'translate',
  quality: 'balanced',
  grid: true,
  snap: false,
  local: false,
  preview: true,
  native: false,
})
const savedLayout = JSON.parse(localStorage.getItem('stage-layout') || 'null')
const layout = reactive(savedLayout || { left: 198, right: 258, bottom: 208 })
const opts = ref(''),
  filter = ref(''),
  shelf = ref(false),
  category = ref('all'),
  source = ref(''),
  scatterAmount = ref(12)
const monitors = ref([]),
  audioLibrary = ref([])
const prefabs = ref([]),
  thumbnails = ref({})
const libraries = ref([]),
  libraryId = ref(''),
  external = shallowRef([]),
  copying = ref(false)
const multiShot = computed(() =>
  settings.scope === 'episode'
    ? shots.value.length > 1
    : settings.scope === 'range' && batchEnd.value > batchStart.value,
)
const renderShots = computed(() =>
  settings.scope === 'episode'
    ? shots.value
    : settings.scope === 'range'
      ? shots.value.slice(batchStart.value, batchEnd.value + 1)
      : shots.value.slice(index.value, index.value + 1),
)
const hasBlur = computed(() =>
  renderShots.value.some((s) => (s.id === sid.value ? shot.value : doc.value?.shots[s.id])?.blur),
)
const availableSpace = ref()
const masterBudget = computed(() => {
  const passes = settings.passes.filter((k) => k !== 'motion' || !hasBlur.value)
  const count = settings.scope === 'frame' ? 1 : renderShots.value.reduce((n, s) => n + frameCount(s, settings), 0)
  const bytes = estimateBytes({ ...settings, passes }, props.episode.project.aspect_ratio, count)
  return count + ' 帧 · ' + (bytes / 2 ** 30).toFixed(2) + ' GiB'
})
function trackMaster(job) {
  const ix = jobs.value.findIndex((j) => j.id === job.id)
  if (ix < 0) jobs.value.unshift(job)
  else jobs.value[ix] = job
  if (job.status === 'DONE' && job.result_json?.video_id) emit('reload')
  poll()
}
watch(multiShot, (multiple) => {
  if (!multiple && settings.device === 'together') settings.device = 'auto'
})
watch(shelf, (open) => {
  if (open)
    guard(async () => {
      libraries.value = (await api.stageLibrary(eid)).items
    })
})
watch(libraryId, (id) => {
  external.value = []
  if (id)
    guard(async () => {
      const result = await api.stageLibrary(eid, id)
      if (libraryId.value === id) external.value = result.items
    })
})
const shelfAssets = computed(() =>
  (libraryId.value ? external.value : [...prefabs.value, ...assets.value]).filter(
    (a) => category.value === 'all' || (category.value === 'rig' ? a.joints?.length : category.value === a.type),
  ),
)
const cameras = computed(() => shot.value?.nodes.filter((n) => n.kind === 'camera') || [])
const activeJob = computed(
  () => jobs.value.find((j) => j.status === 'RUNNING') || jobs.value.find((j) => j.status === 'PENDING'),
)
const sceneTree = computed(() => {
  const list = []
  const children = new Map()
  const search = filter.value.toLowerCase()
  for (const n of shot.value?.nodes || []) {
    const parent = n.parent || ''
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(n)
  }
  function walk(parent, depth) {
    for (const n of children.get(parent) || []) {
      if (n.name?.toLowerCase().includes(search)) list.push({ n, depth })
      walk(n.id, depth + 1)
    }
  }
  walk('', 0)
  return list
})
const audio = computed(() => {
  if (!props.film) return []
  const start = shots.value.slice(0, index.value).reduce((t, s) => t + frames(s), 0)
  return mixedAudio(props.film).flatMap((c) => {
    const item = audioLibrary.value.find((a) => a.id === c.mediaId)
    const from = Math.round((c.offset || 0) * 30) - start,
      to = from + Math.round((c.end - c.start) * 30)
    if (c.muted || !item || to <= 0 || from >= total.value) return []
    return [
      {
        ...c,
        url: item.url,
        name: item.name,
        from: Math.max(0, from),
        to: Math.min(total.value, to),
        offsetSeconds: c.start - from / 30,
      },
    ]
  })
})
const clone = (v) => JSON.parse(JSON.stringify(v))
const changed = ref([]),
  undone = ref([]),
  recovery = shallowRef()
const draftKey = (id) => 'stage-draft-' + eid + '-' + id
function retainDraft() {
  try {
    localStorage.setItem(draftKey(sid.value), JSON.stringify({ revision: doc.value.revision, shot: shot.value }))
  } catch {
    issue('本机临时存储不足，请先保存场景')
  }
}
function recover(restore) {
  const draft = recovery.value
  recovery.value = null
  if (!restore) {
    localStorage.removeItem(draftKey(sid.value))
    return
  }
  select(null)
  shot.value = draft.shot
  commit('恢复未保存的编辑')
}
let view,
  original,
  raf,
  clock,
  saveTimer,
  messageTimer,
  jobTimer,
  writing,
  dead = false,
  serial = 0,
  refreshId = 0
function issue(message) {
  error.value = message
}
function status(message) {
  notice.value = message
  clearTimeout(messageTimer)
  messageTimer = setTimeout(() => (notice.value = ''), 3000)
}
async function guard(fn) {
  try {
    error.value = ''
    return await fn()
  } catch (e) {
    issue(e.message)
    return false
  }
}
const resize = (event, part) => {
  const start = layout[part],
    axis = part === 'bottom' ? 'clientY' : 'clientX',
    sign = part === 'left' ? 1 : -1
  const move = (e) =>
    (layout[part] = Math.max(
      part === 'bottom' ? 126 : 158,
      Math.min(
        (e[axis] - event[axis]) * sign + start,
        part === 'bottom' ? window.innerHeight * 0.56 : window.innerWidth * 0.31,
      ),
    ))
  const end = () => {
    window.removeEventListener('pointermove', move)
    localStorage.setItem('stage-layout', JSON.stringify(layout))
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end, { once: true })
}
function refresh(align = false) {
  if (!view || !shot.value) return
  loading.value = true
  streaming.value = ''
  const id = ++refreshId
  guard(async () => {
    await view.sync(clone(shot.value), assets.value, total.value, frame.value, aspect.value, align)
    if (id === refreshId && !dead) view.select(selected.value)
  }).finally(() => {
    if (id === refreshId) loading.value = false
  })
}
function select(id, multi = false) {
  selected.value = !id
    ? []
    : multi
      ? selected.value.includes(id)
        ? selected.value.filter((v) => v !== id)
        : [...selected.value, id]
      : [id]
  view?.select(selected.value)
}
function setScene(id) {
  skipped.value = 0
  sid.value = id
  prefs.pin = -1
  emit('select', id)
  frame.value = 0
  selected.value = []
  shot.value = doc.value.shots[id] ? clone(doc.value.shots[id]) : blankShot()
  original = JSON.stringify(shot.value)
  recovery.value = null
  try {
    const draft = JSON.parse(localStorage.getItem(draftKey(id)) || 'null')
    if (draft?.shot && JSON.stringify(draft.shot) !== original) recovery.value = draft
    else if (draft) localStorage.removeItem(draftKey(id))
  } catch {
    localStorage.removeItem(draftKey(id))
  }
  changed.value = []
  undone.value = []
  dirty.value = false
  refresh(true)
}
function load() {
  return guard(async () => {
    const data = await api.stage3d(eid)
    if (dead) return
    doc.value = data
    assets.value = data.assets
    prefabs.value = data.prefabs || []
    jobs.value = data.jobs
    if (sid.value) setScene(sid.value)
    if (activeJob.value) poll()
    return true
  })
}
async function save(label = '保存场景', force = false) {
  clearTimeout(saveTimer)
  while (writing) await writing
  if (!doc.value || !shot.value || !sid.value) return false
  if (!dirty.value && (!force || doc.value.shots[sid.value])) return true
  const token = serial,
    id = sid.value,
    body = clone(shot.value)
  saving.value = true
  writing = guard(async () => {
    const data = await api.saveStage(eid, { revision: doc.value.revision, shots: { [id]: body }, label })
    doc.value = data
    if (token === serial && sid.value === id) {
      dirty.value = false
      if (!recovery.value) localStorage.removeItem(draftKey(id))
    }
    return true
  })
  try {
    return await writing
  } finally {
    saving.value = false
    writing = null
  }
}
function commit(label = '编辑', record = true) {
  if (!shot.value) return
  const parents = new Map(shot.value.nodes.map((n) => [n.id, n.parent]))
  for (const n of shot.value.nodes) {
    let parent = n.parent,
      steps = 0
    while (parent) {
      if (parent === n.id || steps++ > 64) {
        shot.value = JSON.parse(original)
        issue('无法循环嵌套')
        return
      }
      parent = parents.get(parent)
    }
  }
  const next = JSON.stringify(shot.value)
  if (original === next) return
  if (record) {
    changed.value.push(original)
    if (changed.value.length > 80) changed.value.shift()
    undone.value = []
  }
  original = next
  serial++
  dirty.value = true
  retainDraft()
  refresh()
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => save(label), 700)
}
function undo(redo = false) {
  const [src, dest] = redo ? [undone.value, changed.value] : [changed.value, undone.value]
  if (!src.length) return
  dest.push(original)
  shot.value = JSON.parse(src.pop())
  select(shot.value.nodes.find((n) => n.id === selected.value.at(-1))?.id)
  commit(redo ? '重做' : '撤销', false)
}
function edit(patch, move = false) {
  const n = node.value
  if (!n || n.locked) return
  const group = move ? shot.value.nodes.filter((o) => selected.value.includes(o.id) && !o.locked) : [n]
  const previous = at(n, frame.value)
  for (const obj of group) {
    const sample = at(obj, frame.value),
      keys = {}
    for (const [field, value] of Object.entries(patch)) {
      const v =
        obj !== n && Array.isArray(value) && sample[field]
          ? value.map((x, i) => sample[field][i] + x - previous[field][i])
          : value
      if (field === 's') for (let i = 0; i < v.length; i++) v[i] = Math.max(0.0001, v[i])
      if (
        animated.includes(field) &&
        obj[field] != null &&
        (auto.value || obj.keys?.some((k) => k[field] !== undefined))
      ) {
        if (frame.value > 0 && !obj.keys?.some((k) => k[field] !== undefined))
          upsertKey(obj, 0, { [field]: obj[field] }, selectedKey.value)
        keys[field] = v
      } else obj[field] = v
    }
    if (Object.keys(keys).length) upsertKey(obj, frame.value, keys, selectedKey.value)
  }
  commit('调整' + n.name)
}
function movePin(i, p) {
  const track = node.value?.ik?.[i]
  if (!track || node.value.locked) return
  upsertKey(track, frame.value, { p }, selectedKey.value)
  commit('定位关键帧')
}
function addKey() {
  const n = node.value
  if (!n || n.locked) return
  const values = Object.fromEntries(
    animated.filter((key) => pose.value[key] != null).map((key) => [key, clone(pose.value[key])]),
  )
  upsertKey(n, frame.value, values, selectedKey.value)
  commit('关键帧')
}
function useCamera() {
  if (node.value?.kind !== 'camera') return
  const s = shot.value
  s.cuts = s.cuts.filter((k) => k.f !== frame.value)
  if (!frame.value) s.camera = node.value.id
  else s.cuts.push({ f: frame.value, id: node.value.id })
  s.cuts.sort((a, b) => a.f - b.f)
  commit('机位切换')
}
function add(kind, asset) {
  if (!kind || !shot.value) return
  const n = object3d(kind)
  n.name += ' ' + (shot.value.nodes.filter((o) => o.kind === kind).length + 1)
  if (kind === 'camera') Object.assign(n, view.capture())
  if (kind === 'spot') n.angle = 45
  if (asset) Object.assign(n, { asset: asset.id, name: asset.name, wear: 0 })
  shot.value.nodes.push(n)
  select(n.id)
  commit('添加' + n.name)
  opts.value = ''
}
function attach(asset) {
  if (!shot.value) return
  if (libraryId.value) {
    if (copying.value) return
    copying.value = true
    const current = sid.value
    return guard(async () => {
      const result = await api.copyStageAsset(eid, libraryId.value, asset.id)
      for (const copy of result.assets) if (!assets.value.some((a) => a.id === copy.id)) assets.value.push(copy)
      if (result.item.type === 'prefab') prefabs.value.unshift(result.item)
      libraryId.value = ''
      status('已加入本项目')
      if (sid.value === current && (result.item.type !== 'texture' || node.value?.color)) attach(result.item)
    }).finally(() => {
      copying.value = false
    })
  }
  if (asset.motionOnly) {
    const actor = node.value
    if (actor?.kind !== 'model' || actor.locked) return status('已加入动作源')
    ;(actor.actions ??= []).push({
      asset: asset.id,
      clip: asset.clips[0],
      start: frame.value,
      end: total.value - 1,
      loop: false,
      speed: 1,
    })
    commit('添加动捕')
  } else if (asset.type === 'prefab') {
    const parts = instantiate(asset.nodes)
    shot.value.nodes.push(...parts)
    select(parts.find((n) => !n.parent)?.id)
    commit('放置预制件')
  } else if (asset.type === 'model') add('model', asset)
  else if (asset.type === 'environment') {
    shot.value.environment = asset.id
    commit('环境光')
  } else if (node.value?.color) edit({ map: asset.id })
  else issue('先选择有材质的对象')
}
function duplicate(scattered = false) {
  if (!node.value) return
  const source = node.value
  const branch = subtree(shot.value.nodes, source.id)
  if (scattered) scatterAmount.value = Math.max(1, Math.min(100, Math.round(scatterAmount.value) || 1))
  const points = scattered ? scatter(scatterAmount.value, Math.floor(Math.random() * 100000)) : [[0.05, 0, 0.05]]
  for (const [dx, dy, dz] of points) {
    const parts = instantiate(branch)
    const n = parts.find((o) => !o.parent)
    n.parent = source.parent
    if (source.track && !n.track) {
      n.track = source.track
      n.follow = source.follow
    }
    if (source.focusTarget && !n.focusTarget) n.focusTarget = source.focusTarget
    n.name += ' · ' + (shot.value.nodes.length + 1)
    n.p[0] += dx * 10
    n.p[2] += dz * 10
    if (scattered) {
      n.r[1] += dy * 360
      n.s = n.s.map((x) => x * (1 + dx * 0.5))
    }
    for (const k of n.keys || [])
      if (k.p) {
        k.p[0] += dx * 10
        k.p[2] += dz * 10
      }
    shot.value.nodes.push(...parts)
    selected.value = [n.id]
  }
  commit(scattered ? '散布' : '复制')
}
function group() {
  const n = object3d('group')
  for (const item of shot.value.nodes) if (selected.value.includes(item.id) && !item.locked) item.parent = n.id
  shot.value.nodes.push(n)
  select(n.id)
  commit('编组')
}
function remove() {
  const s = shot.value
  const items = s.nodes.filter((n) => !selected.value.includes(n.id) || n.locked)
  const cam = items.find((n) => n.kind === 'camera')
  if (!cam) {
    issue('请保留一台摄影机')
    return
  }
  s.nodes = items
  const has = (id) => items.some((n) => n.id === id)
  for (const n of items) {
    if (n.parent && !has(n.parent)) delete n.parent
    if (n.focusTarget && !has(n.focusTarget)) delete n.focusTarget
    if (n.track && !has(n.track)) {
      delete n.track
      delete n.follow
    }
  }
  if (!has(s.camera)) s.camera = cam.id
  if (s.mirror && !has(s.mirror)) delete s.mirror
  s.cuts = s.cuts.filter((c) => has(c.id))
  select(null)
  commit('移除对象')
}
async function packProject() {
  if (!(await save('打包工程', true))) return
  const link = document.createElement('a')
  link.href = '/api/local/backup?format=archive&project=' + pid
  link.download = props.episode.project.title + '.framemark'
  link.click()
}
function storePrefab() {
  guard(async () => {
    if (!node.value || !(await save('保存预制件', true))) return
    const item = await api.saveStagePrefab(eid, {
      segmentId: sid.value,
      nodeId: node.value.id,
      revision: doc.value.revision,
    })
    prefabs.value.unshift(item)
    libraryId.value = ''
    category.value = 'prefab'
    shelf.value = true
  })
}
function deletePrefab(a) {
  if (!window.confirm('移除预制件「' + a.name + '」？')) return
  guard(async () => {
    await api.deleteStagePrefab(eid, a.id)
    prefabs.value = prefabs.value.filter((x) => x.id !== a.id)
  })
}
function drop(e) {
  const id = e.dataTransfer.getData('application/x-framemark-object')
  const a = shelfAssets.value.find((a) => a.id === id)
  if (a) attach(a)
  else if (e.dataTransfer.files.length) doImport(e.dataTransfer.files)
}
function doImport(files) {
  return guard(async () => {
    libraryId.value = ''
    shelf.value = true
    for (const file of files) {
      status('导入 ' + file.name)
      const asset = await api.uploadStageAsset(pid, file)
      if (!assets.value.some((a) => a.id === asset.id)) assets.value.push(asset)
      if (asset.type !== 'texture') attach(asset)
    }
    status('已导入')
  })
}
function pause() {
  playing.value = false
  for (const el of monitors.value) el?.pause()
}
function seek(f) {
  pause()
  frame.value = f
  view?.seek(f)
}
async function changeShot(id, resume = false) {
  pause()
  if (!id || !(await save()) || dead) return
  setScene(id)
  if (!resume) router.replace({ query: { ...router.currentRoute.value.query, segment: id } })
  else {
    await nextTick()
    clock = performance.now()
    playing.value = true
  }
}
async function createShot() {
  await guard(async () => {
    if (shot.value && !(await save())) return
    const data = await api.createSegment(eid, sid.value || '', 5)
    const id = data.segments.find((s) => !shots.value.some((item) => item.id === s.id)).id
    emit('reload')
    setScene(id)
    await save('新镜头', true)
  })
}
function play() {
  if (playing.value) return pause()
  if (frame.value >= total.value - 1) seek(0)
  skipped.value = 0
  clock = performance.now() - (frame.value * 1000) / 30
  playing.value = true
}
function tick(now) {
  if (dead) return
  if (playing.value && !loading.value) {
    const f = Math.floor(Math.max(0, (now - clock) * 0.03))
    skipped.value += Math.max(0, Math.min(f, total.value - 1) - frame.value - 1)
    if (f >= total.value) {
      if (continuous.value && shots.value[index.value + 1]) changeShot(shots.value[index.value + 1].id, true)
      else seek(total.value - 1)
    } else {
      if (frame.value !== f) {
        frame.value = f
        view.seek(f)
      }
      monitors.value.forEach((el, i) => {
        const track = audio.value[i]
        if (track && f >= track.from && f < track.to) {
          const t = track.offsetSeconds + f / 30
          el.volume = Math.max(0, Math.min(1, track.volume ?? 1))
          if (Math.abs(el.currentTime - t) > 0.12) el.currentTime = t
          if (el.paused) el.play().catch(() => {})
        } else el.pause()
      })
    }
  } else if (playing.value) clock = now - (frame.value * 1000) / 30
  view?.draw(playing.value)
  raf = requestAnimationFrame(tick)
}
async function openDialog(kind) {
  pause()
  if (kind === 'history' && !(await save())) return
  if (kind === 'history') history.value = (await api.stageHistory(eid)).items
  if (kind === 'render') {
    batchStart.value = index.value
    batchEnd.value = index.value
    api
      .stageBackends(eid)
      .then((v) => {
        availableSpace.value = v.available
      })
      .catch(() => {
        availableSpace.value = undefined
      })
  }
  dialog.value = kind
}
async function restore(version, one) {
  if (!(await save())) return
  await guard(async () => {
    await api.restoreStage(eid, version, { revision: doc.value.revision, segmentId: one ? sid.value : undefined })
    dialog.value = ''
    await load()
  })
}
function poll() {
  clearTimeout(jobTimer)
  if (!activeJob.value || dead) return
  jobTimer = setTimeout(async () => {
    const j = activeJob.value
    if (!j || dead) return
    await guard(async () => {
      const next = await api.job(j.id)
      jobs.value = jobs.value.map((item) => (item.id === j.id ? next : item))
      if (next.status === 'DONE') {
        status('渲染完成')
        if (next.payload_json.settings.frame != null && !next.payload_json.operation) result.value = next.result_json
        else emit('reload')
      } else if (next.status === 'FAILED') issue(next.error_message)
    })
    poll()
  }, 2000)
}
function submit() {
  guard(async () => {
    if (!(await save('拍摄', true))) return
    const { scope, ...data } = settings
    const ids = renderShots.value.map((s) => s.id)
    data.passes = data.passes.filter((k) => k !== 'motion' || !hasBlur.value)
    if (!ids.length || ids.some((id) => !doc.value.shots[id])) throw Error('所选镜头还未全部搭景')
    const job = await api.renderStage(eid, {
      ...data,
      frame: scope === 'frame' ? frame.value : undefined,
      segmentIds: ids,
      revision: doc.value.revision,
    })
    jobs.value.unshift(job)
    dialog.value = 'jobs'
    poll()
  })
}
function jobAction(job, op) {
  guard(async () => {
    await api.controlStageRender(eid, job.id, op)
    jobs.value = (await api.stage3d(eid)).jobs
    poll()
  })
}
function shortcuts(e) {
  if (
    e.target.closest('input,select,textarea,[contenteditable=true],.creative-agent-panel') ||
    !shot.value ||
    dialog.value ||
    result.value ||
    recovery.value
  )
    return
  const command = e.metaKey || e.ctrlKey,
    key = e.key.toLowerCase()
  const cb = (
    command
      ? { s: () => save('手动保存', true), z: () => undo(e.shiftKey), d: () => duplicate(), g: group }
      : {
          ' ': play,
          i: addKey,
          w: () => (prefs.gizmo = 'translate'),
          e: () => (prefs.gizmo = 'rotate'),
          r: () => (prefs.gizmo = 'scale'),
          f: () => view.fit(node.value?.id),
          delete: remove,
          backspace: remove,
          arrowleft: () => seek(Math.max(0, frame.value - 1)),
          arrowright: () => seek(Math.min(total.value - 1, frame.value + 1)),
        }
  )[key]
  if (cb) {
    e.preventDefault()
    cb()
  }
}
async function syncAgent(e) {
  const a = e.detail?.action || e.detail
  if (a?.tool !== 'stage3d' || (a.episodeId && a.episodeId !== eid)) return
  if (dirty.value) {
    issue('助手已更新工程，当前编辑尚未保存')
    return
  }
  await load()
}
function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen()
  else shell.value.requestFullscreen().catch((e) => issue(e.message))
}
watch([shelf, shelfAssets], async ([open, items], old, onCleanup) => {
  if (!open || !view) return
  let stopped = false
  onCleanup(() => (stopped = true))
  for (const a of items) {
    if (stopped || dead) return
    if (a.motionOnly || !['model', 'environment'].includes(a.type) || thumbnails.value[a.id]) continue
    const src = await view.thumbnail(a).catch(() => null)
    if (src) thumbnails.value[a.id] = src
  }
})
watch(
  () => node.value?.id,
  () => (prefs.pin = -1),
)
watch(prefs, () => view?.configure(prefs))
watch(aspect, () => refresh())
watch(total, () => {
  if (frame.value >= total.value) seek(0)
  refresh()
})
watch(
  () => props.selected,
  (id) => {
    if (id && sid.value !== id && shots.value.some((s) => s.id === id)) changeShot(id)
  },
)
onMounted(async () => {
  try {
    view = viewport(canvas.value, {
      movePin,
      move: (patch) => edit(patch, true),
      select,
      issue,
      streaming: (count, total) => (streaming.value = count + ' / ' + total),
      stats: (data) => (stats.value = data),
      focus: (distance) => (liveFocus.value = distance),
      ready: (meta) => (info.value = meta),
    })
    view.configure(prefs)
    raf = requestAnimationFrame(tick)
    window.addEventListener('keydown', shortcuts)
    window.addEventListener('story:agent-updated', syncAgent)
    await load()
    audioLibrary.value = (await api.workbenchFilmAssets(eid)).items.filter((a) => a.kind === 'audio')
  } catch (e) {
    issue(e.message)
  }
})
onBeforeUnmount(() => {
  pause()
  dead = true
  if (dirty.value) save()
  clearTimeout(saveTimer)
  clearTimeout(messageTimer)
  clearTimeout(jobTimer)
  cancelAnimationFrame(raf)
  view?.dispose()
  window.removeEventListener('keydown', shortcuts)
  window.removeEventListener('story:agent-updated', syncAgent)
})
</script>
<template>
  <div
    class="s3"
    ref="shell"
    :style="{ '--s-left': layout.left + 'px', '--s-right': layout.right + 'px', '--s-bottom': layout.bottom + 'px' }"
  >
    <header class="s3-row s3-toolbar">
      <select :value="sid" @change="changeShot($event.target.value)" aria-label="镜头">
        <option v-for="s in shots" :key="s.id" :value="s.id">
          镜头 {{ labels.get(s.id) }} · {{ s.location || s.duration_seconds + 's' }}
        </option>
      </select>
      <button @click="createShot" :disabled="!doc">＋ 镜头</button>
      <template v-if="shot">
        <b class="s3-sep"></b>
        <button :disabled="!changed.length" @click="undo()" title="撤销 ⌘Z">↶</button>
        <button :disabled="!undone.length" @click="undo(true)" title="重做 ⇧⌘Z">↷</button>
        <button @click="save('手动保存', true)" :disabled="saving">
          {{ saving ? '保存中' : dirty || !doc.shots[sid] ? '保存' : '已保存' }}
        </button>
        <button @click="guard(() => openDialog('history'))">历史 · V{{ doc.revision }}</button
        ><button @click="packProject">打包项目</button>
        <span class="s3-flex"></span>
        <button @click="openDialog('jobs')" class="s3-job">
          {{ activeJob ? activeJob.progress + '%  ' + activeJob.message : '渲染队列' }}
        </button>
        <button @click="openDialog('render')" class="s3-accent">渲染</button>
        <button @click="fullscreen" title="全屏" aria-label="全屏">⛶</button>
      </template>
    </header>
    <div
      v-if="error || notice"
      class="s3-message"
      :class="{ problem: error }"
      role="status"
      @click="error = notice = ''"
    >
      {{ error || notice }}<button v-if="error" @click.stop="load">重新加载</button>
    </div>
    <div v-if="recovery" class="s3-shade">
      <section class="s3-window">
        <strong>V{{ recovery.revision }} 有未保存的编辑</strong>
        <div class="s3-row">
          <button @click="recover(false)">放弃草稿</button><span class="s3-flex"></span
          ><button class="s3-accent" @click="recover(true)">恢复此镜</button>
        </div>
      </section>
    </div>
    <div v-if="doc && !shot" class="s3-empty"><button class="s3-accent" @click="createShot">＋ 新建镜头</button></div>
    <div class="s3-main" v-show="shot">
      <aside class="s3-tree">
        <div class="s3-row s3-title">
          <strong>场景</strong><span>{{ shot?.nodes.length }}</span>
          <span class="s3-flex"></span>
          <select v-model="opts" aria-label="添加对象" @change="add(opts)">
            <option value="" disabled>＋ 添加</option>
            <option v-for="key in Object.keys(kinds).filter((k) => k !== 'model')" :key="key" :value="key">
              {{ kinds[key] }}
            </option>
          </select>
        </div>
        <div class="s3-row s3-search">
          <input v-model="filter" placeholder="搜索对象" aria-label="搜索对象" /><button
            title="世界环境"
            @click="select(null)"
          >
            ☀
          </button>
        </div>
        <StageTree
          :scene-tree="sceneTree"
          :selected="selected"
          @select="select"
          @fit="view.fit($event)"
          @change="commit"
        />
        <div class="s3-row s3-edit">
          <button :disabled="!node" @click="duplicate()">复制</button
          ><button :disabled="!node" @click="group">编组</button
          ><button :disabled="!node || node.locked" @click="remove">移除</button>
        </div>
        <div class="s3-row s3-edit">
          <button @click="shelf = !shelf" :class="{ active: shelf }">资产库 {{ assets.length }}</button
          ><button @click="fileInput.click()">导入</button>
        </div>
      </aside>
      <div class="s3-resize" @pointerdown="resize($event, 'left')"></div>
      <section class="s3-view" @dragover.prevent @drop.prevent="drop">
        <div class="s3-row s3-tools">
          <select v-model="prefs.mode" aria-label="视角">
            <option value="perspective">透视</option>
            <option value="front">正视</option>
            <option value="side">侧视</option>
            <option value="top">顶视</option>
            <option value="camera">摄影机</option>
          </select>
          <template v-if="prefs.mode !== 'camera'">
            <button
              v-for="[k, t] in [
                ['translate', '移动'],
                ['rotate', '旋转'],
                ['scale', '缩放'],
              ]"
              :key="k"
              :class="{ active: prefs.gizmo === k }"
              @click="
                prefs.pin = -1;
                prefs.gizmo = k
              "
            >
              {{ t }}
            </button>
            <button @click="prefs.local = !prefs.local">{{ prefs.local ? '局部' : '世界' }}</button>
            <button @click="prefs.snap = !prefs.snap" :class="{ active: prefs.snap }">吸附</button>
            <button @click="prefs.grid = !prefs.grid" :class="{ active: prefs.grid }">网格</button>
            <button @click="prefs.preview = !prefs.preview" :class="{ active: prefs.preview }">监看</button>
          </template>
          <template v-else>
            <select
              :value="shot && cameraAt(shot, frame)"
              aria-label="机位"
              @change="
                select($event.target.value);
                useCamera()
              "
            >
              <option v-for="c in cameras" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
            <button @click="guides = !guides" :class="{ active: guides }">安全框</button>
            <button @click="prefs.native = !prefs.native" :class="{ active: prefs.native }">光追审片</button>
          </template>
          <span class="s3-flex"></span>
          <button :class="{ active: showStats }" @click="showStats = !showStats">性能</button>
          <select v-model="prefs.quality" aria-label="预览画质">
            <option value="draft">流畅</option>
            <option value="balanced">均衡</option>
            <option value="high">高清</option>
          </select>
        </div>
        <div class="s3-board">
          <canvas ref="canvas" aria-label="三维视口"></canvas>
          <div
            v-if="guides && prefs.mode === 'camera'"
            class="s3-safe"
            :style="{ aspectRatio: aspect, width: 'min(100cqw, ' + aspect * 100 + 'cqh)' }"
          >
            <i></i>
          </div>
          <div class="s3-hud" v-if="shot">
            {{
              loading
                ? '载入 ' + streaming
                : labels.get(sid) + '　' + (cameras.find((c) => c.id === cameraAt(shot, frame))?.name || '')
            }}
            <template v-if="stats?.native?.spp && !playing"> · {{ stats.native.gpu }} · {{ stats.native.spp }} spp</template>
          </div>
          <div class="s3-hud s3-stats" v-if="showStats && stats && !loading">
            <template v-if="playing && stats.fps">{{ stats.fps }} fps · </template>
            <template v-if="playing || skipped">跳帧 {{ skipped }} · </template>
            <template v-if="stats.native?.spp">光追 {{ stats.native.faces }} 面</template>
            <template v-else>{{ stats.calls }} 次绘制 · {{ (stats.triangles / 10000).toFixed(1) }} 万面</template>
            <template v-if="stats.native?.probes"> · {{ stats.native.gpu }} · {{ stats.native.probes }} 探针</template>
            <template v-if="stats.pages.total"> · 分区 {{ stats.pages.used }}/{{ stats.pages.total }}</template>
            <template v-if="stats.geometry">
              · 高模 {{ stats.geometry.ready - stats.geometry.medium }} · 中模 {{ stats.geometry.medium }}
              · {{ (stats.geometry.bytes / 1048576).toFixed(1) }} MiB
              <template v-if="stats.geometry.occluded"> · 遮挡 {{ stats.geometry.occluded }}</template>
              <template v-if="!stats.geometry.pendingQueries && stats.geometry.needed > stats.geometry.selected"> · 已达预算</template>
            </template>
            <template v-if="stats.tiles"> · 贴图 {{ stats.tiles.pages }}/{{ stats.tiles.capacity }}</template>
          </div>
        </div>
        <div class="s3-row s3-footer" v-if="shot">
          <select v-model="source" aria-label="复用布景">
            <option value="">复用布景</option>
            <option v-for="s in shots.filter((o) => o.id !== sid && doc.shots[o.id])" :value="s.id" :key="s.id">
              镜头 {{ labels.get(s.id) }}
            </option>
          </select>
          <button
            v-if="source && source !== sid"
            @click="
              shot = clone(doc.shots[source]);
              source = '';
              select(null);
              commit('复用布景')
            "
          >
            应用
          </button>
          <button
            @click="
              prefs.mode = 'perspective';
              nextTick(() => view.align())
            "
          >
            对齐机位
          </button>
          <template v-if="node && ['model', 'box', 'sphere', 'cylinder', 'torus'].includes(node.kind)">
            <input type="number" min="1" max="100" v-model.number="scatterAmount" aria-label="散布数量" />
            <button @click="duplicate(true)">散布</button>
          </template>
          <span class="s3-flex"></span>
          <button @click="emit('step', 'shots')">分镜</button><button @click="emit('step', 'film')">短片 →</button>
        </div>
        <section v-if="shelf" class="s3-shelf">
          <div class="s3-row">
            <select v-model="libraryId" aria-label="素材项目" :disabled="copying">
              <option value="">本项目</option>
              <option v-for="project in libraries" :key="project.id" :value="project.id">{{ project.title }}</option>
            </select>
            <select v-model="category" aria-label="素材类型">
              <option value="all">全部</option>
              <option value="model">模型</option>
              <option value="rig">角色</option>
              <option value="prefab">预制件</option>
              <option value="texture">材质</option>
              <option value="environment">环境</option></select
            ><span class="s3-flex"></span><button :disabled="!node" @click="storePrefab">存为预制件</button
            ><button @click="fileInput.click()">＋ 导入</button><button @click="shelf = false">收起</button>
          </div>
          <div class="s3-cards">
            <div v-for="a in shelfAssets" :key="a.id" class="s3-card">
              <button
                :title="a.name + '  ' + (a.source || '')"
                draggable="true"
                @dragstart="$event.dataTransfer.setData('application/x-framemark-object', a.id)"
                @click="attach(a)"
              >
                <img
                  v-if="a.type === 'texture' || thumbnails[a.id]"
                  :src="thumbnails[a.id] || a.url"
                  alt=""
                  draggable="false"
                /><span v-else>{{
                  a.type === 'prefab' ? '❖' : a.joints?.length ? '♙' : a.type === 'environment' ? '☼' : '⬡'
                }}</span>
                <small>{{ a.name }}</small>
              </button>
              <button
                v-if="a.type === 'prefab' && !libraryId"
                class="s3-del"
                aria-label="移除预制件"
                @click="deletePrefab(a)"
              >
                <StoryCloseIcon />
              </button>
            </div>
          </div>
        </section>
      </section>
      <div class="s3-resize" @pointerdown="resize($event, 'right')"></div>
      <StageInspector
        v-if="shot"
        :shot="shot"
        :node="node"
        :pose="pose"
        :frame="frame"
        :assets="assets"
        :info="info"
        :cast="episode.cast"
        :showBones="prefs.bones"
        :pin="prefs.pin"
        @bones="prefs.bones = !prefs.bones"
        @pin="prefs.pin = $event"
        @issue="issue"
        :live-focus="liveFocus"
        :ease="selectedKey"
        :total="total"
        @change="commit"
        @edit="edit"
        @key="addKey"
        @camera="useCamera"
        @capture="edit(view.capture())"
        @focus="view.fit(node.id)"
      />
    </div>
    <div v-if="shot" class="s3-resize horizontal" @pointerdown="resize($event, 'bottom')"></div>
    <StageTimeline
      v-if="shot"
      :shot="shot"
      :node="node"
      :frame="frame"
      :total="total"
      :playing="playing"
      :auto="auto"
      :continuous="continuous"
      :ease="selectedKey"
      :audio="audio"
      @auto="auto = !auto"
      @continuous="continuous = !continuous"
      @change="commit"
      @key="addKey"
      @seek="seek"
      @play="play"
      @select="select"
      @ease="selectedKey = $event"
      @preview="view.preview(shot, frame)"
    />
    <audio v-for="track in audio" :key="track.id" :src="track.url" ref="monitors" preload="metadata"></audio>
    <input
      hidden
      multiple
      ref="fileInput"
      type="file"
      accept=".glb,.gltf,.fbx,.obj,.bvh,.hdr,.png,.jpg,.jpeg,.webp"
      @change="
        doImport([...$event.target.files]);
        $event.target.value = ''
      "
    />
    <div v-if="dialog || result" class="s3-shade" @pointerdown.self="result ? (result = null) : (dialog = '')">
      <section v-if="result" class="s3-player">
        <img v-if="result.output_url.endsWith('.png')" :src="result.output_url" alt="渲染结果" />
        <video v-else controls autoplay :src="result.output_url"></video>
        <div class="s3-row">
          <a :href="result.output_url" download>下载</a>
          <MasterPanel
            v-if="result.master"
            :episode-id="eid"
            :master="result.master"
            :proxy="result.output_url"
            @task="trackMaster"
          /><span class="s3-flex"></span><button @click="result = null">关闭</button>
        </div>
      </section>
      <section v-else class="s3-window" :class="{ 's3-render': dialog === 'render' }">
        <div class="s3-row">
          <strong>{{ { history: '工程历史', jobs: '渲染队列', render: '渲染' }[dialog] }}</strong
          ><span class="s3-flex"></span><button @click="dialog = ''">关闭</button>
        </div>
        <template v-if="dialog === 'render'">
          <label
            >范围<select v-model="settings.scope">
              <option value="frame">当前帧</option>
              <option value="shot">当前镜头</option>
              <option value="range">指定镜头</option>
              <option value="episode">全剧集</option>
            </select></label
          >
          <div v-if="settings.scope === 'range'" class="s3-row">
            <select v-model="batchStart" aria-label="起始镜头">
              <option v-for="(s, i) in shots" :value="i" :key="s.id">{{ labels.get(s.id) }}</option></select
            >至
            <select v-model="batchEnd" aria-label="结束镜头">
              <option v-for="(s, i) in shots" :value="i" :key="s.id">{{ labels.get(s.id) }}</option>
            </select>
          </div>
          <label
            >设备<select v-model="settings.device">
              <option value="auto">自动</option>
              <option value="local">本机</option>
              <option value="remote">远程 · 4080</option>
              <option v-if="multiShot" value="together">双机协同 · 本机 + 4080</option>
            </select></label
          >
          <label
            >分辨率<select v-model="settings.height">
              <option :value="720">720p</option>
              <option :value="1080">1080p</option>
              <option :value="2160">4K</option>
            </select></label
          >
          <label
            >渲染质量
            <select v-model="settings.profile" @change="settings.samples = renderProfiles[settings.profile].samples">
              <option v-for="(profile, key) in renderProfiles" :key="key" :value="key">{{ profile.name }}</option>
            </select>
          </label>
          <label v-if="doc.backends?.length > 1"
            >渲染器<select v-model="settings.backend">
              <option v-for="backend in doc.backends" :key="backend.id" :value="backend.id">{{ backend.name }}</option>
            </select></label
          >
          <label v-if="settings.scope !== 'frame'"
            >输出帧率<select v-model="settings.rate">
              <option v-for="(label, k) in rates" :key="k" :value="String(k)">{{ label }} fps</option>
            </select></label
          >
          <label
            >显示变换<select v-model="settings.view">
              <option v-for="(label, k) in views" :key="k" :value="k">{{ label }}</option>
            </select></label
          >
          <label>采样上限<input v-model.number="settings.samples" type="number" min="1" max="1024" /></label>
          <label
            >交付<select v-model="settings.master">
              <option :value="false">审片</option>
              <option :value="true">审片 + 多层 EXR</option>
            </select></label
          >
          <section class="s3-passes" v-if="settings.master">
            <label v-for="(title, k) of passOptions" :key="k">
              <input v-if="k === 'motion' && hasBlur" type="checkbox" disabled />
              <input v-else type="checkbox" :value="k" v-model="settings.passes" />
              {{ title }}
            </label>
            <small v-if="hasBlur">运动模糊已启用，矢量通道不可用</small>
            <small>未压缩估算　{{ masterBudget }}</small>
            <small v-if="availableSpace != null">本机可用　{{ (availableSpace / 2 ** 30).toFixed(1) }} GiB</small>
          </section>
          <label v-if="settings.scope !== 'frame'">渲染后采用<input type="checkbox" v-model="settings.adopt" /></label>
          <button class="s3-wide s3-accent" @click="submit">开始渲染</button>
        </template>
        <template v-if="dialog === 'jobs'">
          <p v-if="!jobs.length">暂无任务</p>
          <article v-for="j in jobs" :key="j.id">
            <div class="s3-row">
              <strong
                >{{
                  j.payload_json.operation?.type === 'grade'
                    ? '母版调色 · '
                    : j.payload_json.operation?.type === 'repair'
                      ? '母版校验 · '
                      : ''
                }}{{ j.payload_json.targets.map((t) => labels.get(t.id)).join('、') }} ·
                {{ j.payload_json.settings.height }}p ·
                {{ renderProfiles[j.payload_json.settings.profile || 'standard'].name }} ·
                {{ j.payload_json.settings.samples }} 采样 · {{ rates[j.payload_json.settings.rate || '30'] }} fps{{
                  j.payload_json.settings.master ? ' · EXR' : ''
                }}</strong
              ><span class="s3-flex"></span>{{ j.message }}
            </div>
            <div class="s3-row" v-if="['RUNNING', 'PENDING'].includes(j.status)">
              <progress :value="j.progress" max="100"></progress><button @click="jobAction(j, 'cancel')">取消</button>
            </div>
            <template v-if="j.status === 'FAILED' || j.status === 'CANCELLED'"
              ><p>{{ j.error_message }}</p>
              <button @click="jobAction(j, 'resume')">续渲</button></template
            >
            <div v-for="item in j.result_json?.items" :key="item.output_url" class="s3-row">
              <button @click="result = item">
                {{ labels.get(item.segment_id) }} · {{ item.adopted ? '已采用' : '预览' }}
              </button>
              <MasterPanel
                v-if="item.master"
                :episode-id="eid"
                :master="item.master"
                :proxy="item.output_url"
                @task="trackMaster"
              />
            </div>
          </article>
        </template>
        <template v-if="dialog === 'history'">
          <p v-if="!history.length">暂无版本</p>
          <article v-for="v in history" :key="v.id" class="s3-row">
            <span>V{{ v.revision }} · {{ v.label }}</span
            ><span class="s3-flex"></span><button @click="restore(v.id, true)">恢复此镜</button
            ><button @click="restore(v.id, false)">恢复全部</button>
          </article>
        </template>
      </section>
    </div>
  </div>
</template>
