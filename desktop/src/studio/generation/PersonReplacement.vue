<script setup>
import { computed, inject, ref } from 'vue'
import { storyApi } from '@/api/story.js'
import StoryCloseIcon from '@/components/StoryCloseIcon.vue'
import { vgenvModelName, vgenvTiers } from '../../../desktop/vgenv-model.mjs'
import { executionKey, sessionKey, historyKey, statusKey } from '@/studio/keys.js'

const props = defineProps({ segment: Object, video: Object, start: Number, disabled: Boolean })
const { closeVideoHistory } = inject(historyKey)
const { videoHistoryPlayer } = inject(statusKey)
const { pollVideo } = inject(executionKey)
const { episode } = inject(sessionKey)
const dialog = ref(null)
const player = ref(null)
const start = ref(0)
const seconds = ref(5)
const length = ref(0)
const tier = ref('standard')
const prompt = ref('')
const preserve = ref(true)
const audio = ref(false)
const identity = ref(null)
const busy = ref(false)
const error = ref('')
const tiers = vgenvTiers.filter(t => t.value !== 'swift')
const portraits = computed(() => (episode.value?.project.cast || [])
  .filter(c => c.face_url || c.full_body_url)
  .map(c => ({ id:c.id, url:c.face_url || c.full_body_url, name:c.extracted_name })))
const frames = computed(() => [
  ...(props.segment.frame_url ? [{ number:1, url:props.segment.frame_url }] : []),
  ...(props.segment.shot_images || []),
].map(item => ({ frame:true, name:'分镜图 ' + item.number, url:item.url })))
const limit = computed(() => Math.min(15, Math.floor(length.value - start.value)))
const valid = computed(() => identity.value && Number.isFinite(start.value) && start.value >= 0 &&
  Number.isInteger(seconds.value) && seconds.value >= 2 && seconds.value <= limit.value)

function seek() {
  if (!Number.isFinite(start.value)) return
  if (player.value) player.value.currentTime = start.value
  if (limit.value >= 2) seconds.value = Math.min(seconds.value, limit.value)
}

async function open() {
  videoHistoryPlayer.value?.pause()
  player.value.src = props.video.output_url
  dialog.value.showModal()
  length.value = 0
  identity.value = null
  error.value = ''
  busy.value = true
  try {
    const [info, config] = await Promise.all([storyApi.videoInfo(props.video.output_url), storyApi.aiSettings()])
    if (!config.hasVgenvApiKey) throw Error('请在「AI 接口」保存 vgenv 密钥')
    length.value = info.duration
    if (length.value < 2) throw Error('源视频不足 2 秒')
    start.value = Math.min(props.start, Math.floor((info.duration - 2) * 100) / 100)
    seconds.value = Math.min(5, limit.value)
    tier.value = tiers.find(item => item.value === config.vgenvTier)?.value || 'standard'
    preserve.value = audio.value = info.hasAudio
    identity.value = portraits.value.find(c => props.segment.characters?.some(item => item.id === c.id)) || null
    seek()
  } catch (e) { error.value = e.message }
  finally { busy.value = false }
}

async function upload(event) {
  const file = event.target.files[0]
  if (!file) return
  event.target.value = ''
  busy.value = true
  error.value = ''
  try {
    const media = await storyApi.uploadMedia(file, 'image', props.segment.project_id)
    identity.value = { assetId:media.asset_id, url:media.url, name:file.name }
  } catch (e) { error.value = e.message }
  finally { busy.value = false }
}

async function submit() {
  if (!valid.value || busy.value || props.disabled) return
  busy.value = true
  error.value = ''
  try {
    const segment = props.segment
    const result = await storyApi.generateVideo(segment.id, {
      modelName:vgenvModelName, creationIntent:'person_replacement', sourceVideoId:props.video.id,
      motionStartSeconds:start.value, durationSeconds:seconds.value, vgenvTier:tier.value, prompt:prompt.value,
      identityFrameUrl:identity.value.frame ? identity.value.url : undefined,
      identityAssetId:identity.value.assetId, identityCastId:identity.value.id, identityUrl:identity.value.url,
      preserveSourceAudio:preserve.value,
    })
    if (episode.value?.id !== segment.episode_id) return
    segment.pending_local_video = result
    void pollVideo(result.id, segment.id)
    closeVideoHistory()
  } catch (e) { error.value = e.message }
  finally { busy.value = false }
}
</script>

<template>
  <button type="button" :disabled="disabled" @click="open">人物替换</button>
  <Teleport to="body">
    <dialog ref="dialog" class="person-replacement" aria-label="人物替换" @keydown.esc.stop
      @cancel="busy && $event.preventDefault()" @close="player.pause(); player.removeAttribute('src'); player.load()">
      <form @submit.prevent="submit">
        <header><strong>人物替换</strong><span>vgenv · 768P · {{ video.aspect_ratio || episode.project.aspect_ratio }} · 源 V{{ video.version_no }}</span>
          <button type="button" aria-label="关闭" :disabled="busy" @click="dialog.close()"><StoryCloseIcon /></button>
        </header>
        <div class="replace-media">
          <video ref="player" preload="metadata" controls playsinline
            @timeupdate="!$event.target.paused && $event.target.currentTime >= start + seconds && $event.target.pause()"
            @play="(player.currentTime < start || player.currentTime >= start + seconds) && seek()" />
          <label>
            <img v-if="identity" :src="identity.url" :alt="identity.name" />
            <span>{{ identity ? '更换图片' : '上传人物图' }}</span>
            <input type="file" accept="image/png,image/jpeg,image/webp" :disabled="busy" @change="upload" />
          </label>
        </div>
        <div v-if="portraits.length || frames.length" class="replace-cast">
          <button v-for="f in frames" :key="f.url" :aria-pressed="identity?.url === f.url"
            type="button" :disabled="busy" @click="identity = f">{{ f.name }}</button>
          <button v-for="c in portraits" :key="c.id" :aria-pressed="identity?.id === c.id"
            type="button" :disabled="busy" @click="identity = c">{{ c.name }}</button>
        </div>
        <div class="replace-options">
          <label>起点（秒）<input v-model.number="start" type="number" step="any" min="0" :max="length-2" @change="seek" /></label>
          <label>时长（秒）<input v-model.number="seconds" type="number" step="1" min="2" :max="limit" /></label>
          <label>档位<select v-model="tier"><option v-for="t in tiers" :key="t.value" :value="t.value">{{ t.label }}</option></select></label>
        </div>
        <textarea v-model="prompt" rows="2" maxlength="2000" placeholder="换人要求（选填）" aria-label="换人要求" />
        <p v-if="error || (!busy && !valid && identity)" role="alert">{{ error || '请选取 2–15 整秒，且不超出源视频' }}</p>
        <footer><label><input v-model="preserve" type="checkbox" :disabled="!audio" /> 保留原声</label>
          <button type="submit" class="primary" :disabled="disabled || busy || !valid">生成新版本</button>
        </footer>
      </form>
    </dialog>
  </Teleport>
</template>
