import { computed, ref, watch } from 'vue'

export function useStageReview({ result }) {
  const reviewVideo = ref(null)
  const showingPatch = ref(false)
  const samplingStats = computed(() => result.value?.stats?.lightSamplingStats)
  const reviewPatch = computed(() => samplingStats.value?.patch)
  function regionStyle({ x, y, width, height }) {
    const [w, h] = result.value.resolution
    return { left: x / w * 100 + '%', top: y / h * 100 + '%', width: width / w * 100 + '%', height: height / h * 100 + '%' }
  }
  const refinementBoxes = computed(() => (samplingStats.value?.regions || []).map(([x, y, right, bottom]) =>
    regionStyle({ x, y, width: right - x, height: bottom - y })))
  watch(result, () => { showingPatch.value = false })
  function togglePatch() {
    showingPatch.value = !showingPatch.value
    if (showingPatch.value && reviewVideo.value) {
      reviewVideo.value.pause()
      reviewVideo.value.currentTime = reviewPatch.value.seconds
    }
  }
  function checkPatchTime() {
    if (showingPatch.value && Math.abs(reviewVideo.value.currentTime - reviewPatch.value.seconds) > .016)
      showingPatch.value = false
  }

  return { reviewVideo, showingPatch, samplingStats, reviewPatch, regionStyle, refinementBoxes, togglePatch, checkPatchTime }
}
