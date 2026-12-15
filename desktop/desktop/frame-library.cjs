const { shotNumbers } = require('./shot-numbers.mjs')

function createFrameLibrary(store) {
  function shotLabelFor(shot, cache = null) {
    if (!shot) return ''
    if (cache && cache.has(shot.episode_id)) {
      return cache.get(shot.episode_id).get(shot.id) || `${shot.scene_order || 1}-${shot.segment_index || 1}`
    }
    const labels = shotNumbers(shot.episode_id ? store.list('segment', shot.episode_id) : [shot])
    if (cache && shot.episode_id) cache.set(shot.episode_id, labels)
    return labels.get(shot.id) || `${shot.scene_order || 1}-${shot.segment_index || 1}`
  }

  function add(media, { shot = undefined, episodeId = shot?.episode_id, source = 'imported' } = {}) {
    const current = store.get(media.id) || media
    if (current.frame_library) return current
    const episode = store.get(episodeId)
    const project = store.get(shot?.project_id || episode?.project_id)
    const label = shotLabelFor(shot)
    return store.put('media', {
      ...current,
      shot_image_preview: undefined,
      frame_library: {
        title: label ? `镜头 ${label} · 分镜图` : '分镜图',
        project_id: project?.id || shot?.project_id || episode?.project_id || null,
        project_title: project?.title || '',
        episode_id: episodeId || null,
        segment_id: shot?.id || null,
        source,
      },
    })
  }

  function backfill() {
    const images = new Map(store.list('media')
      .filter(item => item.url && item.mime_type?.startsWith('image/'))
      .map(item => [item.url, item]))
    const segments = store.list('segment')
    const shots = new Map(segments.filter(shot => shot.frame_url)
      .map(shot => [shot.frame_url, shot]))
    const generated = store.list('job').filter(job => job.job_type === 'STORYBOARD_FIRST_FRAME'
      && job.status === 'DONE' && !job.payload_json?.deferred_frame_binding)
    const entries = generated.map(job => {
      const url = job.result_json?.url
      return {
        media: images.get(url),
        shot: store.get(job.payload_json?.segment_id) || shots.get(url),
        episodeId: job.episode_id,
        source: 'generated',
      }
    })
    for (const [url, shot] of shots) entries.push({ media: images.get(url), shot })
    for (const shot of segments) {
      for (const image of shot.shot_images || []) {
        const media = (image?.media_id && store.get(image.media_id)) || (image?.url && images.get(image.url))
        if (media) entries.push({ media, shot })
      }
    }
    store.transaction(() => {
      for (const { media, ...origin } of entries) {
        if (media && !media.frame_library) add(media, origin)
      }
    })
  }

  function list() {
    const labelCache = new Map()
    return store.list('media')
      .filter(item => item.frame_library && item.url && item.mime_type?.startsWith('image/'))
      .map(({ id, url, created_at, frame_library, is_washed }) => {
        const shot = frame_library.segment_id ? store.get(frame_library.segment_id) : null
        const episode = (frame_library.episode_id || shot?.episode_id)
          ? store.get(frame_library.episode_id || shot?.episode_id)
          : null
        const isCurrent = Boolean(shot && (
          shot.frame_url === url
          || (shot.shot_images || []).some(img => img.url === url || img.media_id === id)
        ))
        const label = shotLabelFor(shot, labelCache)
        return {
          id,
          category: 'frame',
          media_id: id,
          url,
          created_at,
          title: label ? `镜头 ${label} · 分镜图` : frame_library.title,
          shot_label: label,
          project_id: frame_library.project_id || shot?.project_id || episode?.project_id || null,
          project_title: store.get(frame_library.project_id || shot?.project_id)?.title || frame_library.project_title,
          episode_id: frame_library.episode_id || shot?.episode_id || null,
          episode_no: episode?.episode_no || null,
          segment_id: frame_library.segment_id || null,
          segment_index: shot?.segment_index || null,
          scene_key: shot ? String(shot.scene_key || shot.location || '') : '',
          location: shot?.location || '',
          is_current: isCurrent,
          is_washed: is_washed === true,
          source: frame_library.source,
        }
      })
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
  }

  function listShotImages() {
    const images = new Map(store.list('media').filter(item => item.mime_type?.startsWith('image/'))
      .map(item => [item.url, item]))
    const scenes = new Map(store.list('scene').map(scene => [scene.id, scene]))
    const projects = new Map(store.list('project').map(project => [project.id, project.title]))
    const projectsByVersion = new Map()
    for (const shot of store.list('segment')) {
      if (!shot.scene_version_id || !projects.has(shot.project_id)) continue
      if (!projectsByVersion.has(shot.scene_version_id)) projectsByVersion.set(shot.scene_version_id, new Set())
      projectsByVersion.get(shot.scene_version_id).add(shot.project_id)
    }
    const sceneImages = store.list('scene-version').flatMap(version => {
      const scene = scenes.get(version.scene_id)
      if (!scene || version.status !== 'LOCKED' || !version.reference_url) return []
      const projectIds = new Set(projectsByVersion.get(version.id))
      for (const id of [scene.project_id, version.project_id]) {
        if (projects.has(id)) projectIds.add(id)
      }
      const media = images.get(version.reference_url)
      return [{
        id: version.id,
        favorite_id: scene.id,
        category: 'scene',
        media_id: media?.id || null,
        is_washed: media?.is_washed === true,
        url: version.reference_url,
        title: scene.name,
        description: version.description || scene.description,
        prompt: version.prompt,
        version_no: version.version_no,
        project_ids: [...projectIds],
        project_title: [...projectIds].map(id => projects.get(id)).join('、'),
      }]
    })
    const frames = list().map(item => ({
      ...item, project_ids: item.project_id ? [item.project_id] : [],
    }))
    return [...sceneImages, ...frames]
  }

  return { add, backfill, list, listShotImages }
}

module.exports = { createFrameLibrary }
