export const filmResolutions = {480:'480P', 720:'720P', 768:'768P', 1080:'1080P', 1536:'2K', 2160:'4K'}
export const rifeRates = [48, 60]
export const filmFrameRates = [24, 25, 30, ...rifeRates]
export const defaultFilmEdge = 1536
export const defaultFilmFps = 24

// Preserve a comparable bit budget per frame at higher rates.
export function filmTargetKbps(width,height,fps,crf) {
  return Math.max(2200,Math.round(width * height * fps * (crf < 20 ? .24 : .20) / 1000))
}

// Earlier drafts stored the generic QHD short edge for the 2K preset.
export const filmTargetEdge = edge => edge == null || edge === 1440 ? defaultFilmEdge : edge

export function filmDimensions(edge, ratio) {
  const short = Math.ceil(edge / 2) * 2
  if (ratio === '1:1') return [short, short]
  const long = ratio === '4:3' || ratio === '3:4' ? Math.ceil(short * 4 / 3 / 2) * 2
    : short === 1536 ? 2688 : Math.ceil(short / 9) * 16
  return ratio === '9:16' || ratio === '3:4' ? [short, long] : [long, short]
}

export function filmQualityWarnings(info, edge, fps, ratio = '16:9') {
  const issues = {}
  if (!info) return issues
  edge = filmTargetEdge(edge)
  const [width, height] = filmDimensions(edge, ratio)
  if (info.width < width || info.height < height) {
    issues.resolution = `分辨率不足 · ${info.width} × ${info.height}，目标 ${filmResolutions[edge]}（${width} × ${height}）`
  }
  if (info.fps > 0 && info.fps < fps) {
    issues.fps = `帧率不足 · ${Number(info.fps.toFixed(3))} fps，目标 ${fps} fps`
  }
  return issues
}
