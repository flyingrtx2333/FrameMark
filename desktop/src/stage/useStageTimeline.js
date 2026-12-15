import { nextTick } from 'vue'

export function useStageTimeline({
  router,
  shots,
  index,
  total,
  frame,
  playing,
  continuous,
  loading,
  skipped,
  monitors,
  audio,
  getView,
  isClosed,
  setScene,
  save,
}) {
  let raf, clock

  function startTimeline() {
    raf = requestAnimationFrame(tick)
  }

  function stopTimeline() {
    pause()
    cancelAnimationFrame(raf)
  }

  function pause() {
    playing.value = false
    for (const el of monitors.value) el?.pause()
  }

  function seek(f) {
    pause()
    frame.value = f
    getView()?.seek(f)
  }

  async function changeShot(id, resume = false) {
    pause()
    if (!id || !(await save()) || isClosed()) return
    setScene(id)
    if (!resume) router.replace({ query: { ...router.currentRoute.value.query, segment: id } })
    else {
      await nextTick()
      clock = performance.now()
      playing.value = true
    }
  }

  function play() {
    if (playing.value) return pause()
    if (frame.value >= total.value - 1) seek(0)
    skipped.value = 0
    clock = performance.now() - (frame.value * 1000) / 30
    playing.value = true
  }

  function tick(now) {
    if (isClosed()) return
    if (playing.value && !loading.value) {
      const f = Math.floor(Math.max(0, (now - clock) * 0.03))
      skipped.value += Math.max(0, Math.min(f, total.value - 1) - frame.value - 1)
      if (f >= total.value) {
        if (continuous.value && shots.value[index.value + 1]) changeShot(shots.value[index.value + 1].id, true)
        else seek(total.value - 1)
      } else {
        if (frame.value !== f) {
          frame.value = f
          getView().seek(f)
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
    getView()?.draw(playing.value)
    raf = requestAnimationFrame(tick)
  }

  return { pause, seek, changeShot, play, startTimeline, stopTimeline }
}
