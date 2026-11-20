export function videoElapsedSeconds(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null
}

export function formatVideoElapsed(value) {
  const seconds = videoElapsedSeconds(value)
  if (seconds === null) return '—'
  const remainder = seconds % 60
  const minutes = Math.floor(seconds / 60) % 60
  const hours = Math.floor(seconds / 3600)
  if (hours) return `${hours}小时${minutes}分${remainder}秒`
  if (minutes) return `${minutes}分${remainder}秒`
  return `${remainder}秒`
}

export function videoProgressPercent(video) {
  if (video?.status === 'SUCCEEDED') return 100
  // Only an explicit percentage is usable: task age, video duration and poll count
  // do not measure the provider's generation progress.
  const value = video?.progress_percent
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const percent = Number(value)
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null
  return Math.round(percent * 10) / 10
}

export function localH3ProgressLabel(video) {
  if (video?.billing_mode !== 'LOCAL_H3') return ''
  const phase = { waiting: '等待调度', encode: '编码', transfer: '传输缓存', release: '释放编码模型', render: '生成视频', download: '导回帧章' }[video.phase]
  const steps = video.progress_steps
  return [video.machine, phase,
    video.status === 'QUEUED' && video.queue_position ? `排队第 ${video.queue_position} 位` : '',
    Array.isArray(steps) && video.status === 'RUNNING' ? `${steps[0]}/${steps[1]} 步` : '',
  ].filter(Boolean).join(' · ')
}
