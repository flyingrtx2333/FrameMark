export function localVideoThumbnailUrl(video) {
  if (!video?.id || !/^\/media\/[a-f0-9-]+\.(mp4|webm)$/i.test(video.output_url || '')) return ''
  return `/api/story/videos/${encodeURIComponent(video.id)}/thumbnail?v=${encodeURIComponent(video.output_url)}`
}
