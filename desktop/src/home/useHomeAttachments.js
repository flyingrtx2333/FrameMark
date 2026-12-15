// @ts-check
import { computed, onScopeDispose, ref } from 'vue'

/** @typedef {{id:string, file:File|null, name:string, sizeLabel:string, previewUrl:string,
 * mediaType:'image'|'video', assetId:string, sourceQuickVideoId?:string}} Attachment */

/** @param {File} file */
const fingerprint = file => [file.name, file.size, file.lastModified].join(':')

/** @param {import('vue').Ref<string>} error */
export function useHomeAttachments(error) {
  /** @type {import('vue').Ref<Attachment[]>} */
  const attachments = ref([])
  const counts = computed(() => attachments.value.reduce((n, item) => {
    n[item.mediaType]++
    return n
  }, { image:0, video:0 }))

  /** @param {Iterable<File>} files */
  function add(files, videoLimit = 3) {
    const existing = new Set(attachments.value.filter(item => item.file).map(item => fingerprint(item.file)))
    let rejected = ''
    for (const file of files) {
      const video = file.type === 'video/mp4'
      if (video && !videoLimit) {
        rejected = '当前工作流不支持参考视频'
        continue
      }
      if (!video && !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        rejected = '仅支持 JPEG、PNG、WebP 图片或 MP4 视频'
        continue
      }
      const key = fingerprint(file)
      if (existing.has(key)) continue
      if (attachments.value.length >= 12) {
        rejected = '参考素材合计最多 12 个'
        break
      }
      if (video ? counts.value.video >= videoLimit : counts.value.image >= 9) {
        rejected = video ? `参考视频最多 ${videoLimit} 段` : '参考图片最多 9 张'
        continue
      }
      if (!file.size || file.size > (video ? 250 : 10) * 1024 * 1024) {
        rejected = video ? '单个参考视频不能超过 250MB' : '单张参考图片不能超过 10MB'
        continue
      }
      existing.add(key)
      attachments.value.push({
        id:key, file, name:file.name, assetId:'', previewUrl:URL.createObjectURL(file),
        mediaType:video ? 'video' : 'image',
        sizeLabel:file.size < 1048576 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / 1048576).toFixed(1)} MB`,
      })
    }
    if (rejected) error.value = rejected
  }

  /** @param {number} index */
  function remove(index) {
    const [item] = attachments.value.splice(index, 1)
    if (item?.file) URL.revokeObjectURL(item.previewUrl)
  }

  function clear() {
    for (const item of attachments.value) if (item.file) URL.revokeObjectURL(item.previewUrl)
    attachments.value = []
  }

  onScopeDispose(clear)
  return { attachments, counts, add, remove, clear }
}
