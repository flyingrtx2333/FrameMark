const {installAssetIndex,assetKeys} = require('./asset-index.cjs')
const { shotNumbers } = require('./shot-numbers.mjs')

function createFrameLibrary(store) {
  installAssetIndex(store)
  const shotRows = store.db.prepare(`SELECT id,json_extract(body,'$.scene_order') scene_order,
    json_extract(body,'$.scene_key') scene_key,json_extract(body,'$.location') location
    FROM documents WHERE kind='segment' AND parent=? ORDER BY json_extract(body,'$.segment_index'),updated,rowid`)
  function shotLabelFor(shot, cache = null) {
    if (!shot) return ''
    if (cache && cache.has(shot.episode_id)) {
      return cache.get(shot.episode_id).get(shot.id) || `${shot.scene_order || 1}-${shot.segment_index || 1}`
    }
    const labels = shotNumbers(shot.episode_id ? shotRows.all(shot.episode_id) : [shot])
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

  function backfill(once = false) {
    if (once && store.db.prepare("SELECT 1 FROM local_migrations WHERE name='frames-v1'").get()) return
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
      store.db.exec("INSERT OR IGNORE INTO local_migrations VALUES ('frames-v1')")
    })
  }

  function frame({id,url,created_at,frame_library,is_washed},labelCache) {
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
  }

  function video(item) {
    const shot = item.segment_id ? store.get(item.segment_id) : null
    const episodeId = item.episode_id || shot?.episode_id || null
    const sourceEpisode = episodeId ? store.get(episodeId) : null
    const projectId = item.project_id || shot?.project_id || sourceEpisode?.project_id || null
    const sourceProject = projectId ? store.get(projectId) : null
    return {
      id: item.id,
      url: item.output_url,
      output_url: item.output_url,
      thumbnail_url: item.thumbnail_url || shot?.frame_url || '',
      created_at: item.created_at || '',
      duration_seconds: Number(item.duration_seconds || 0),
      version_no: Number(item.version_no || 1),
      model_name: item.model_name || '',
      prompt: item.prompt || shot?.video_prompt || '',
      project_id: projectId,
      project_title: sourceProject?.title || '',
      episode_id: episodeId,
      episode_no: sourceEpisode?.episode_no || null,
      segment_id: item.segment_id || null,
      segment_index: shot?.segment_index || null,
      scene_key: shot ? String(shot.scene_key || shot.location || '') : '',
      location: shot?.location || '',
      is_current: Boolean(shot && shot.current_video_id === item.id),
      label: shot ? `镜头 ${shot.segment_index}` : String(item.prompt || '快速生成').slice(0, 24),
    }
  }

  const links = store.db.prepare(`SELECT DISTINCT json_extract(body,'$.project_id') AS id
    FROM documents WHERE kind='segment' AND json_extract(body,'$.scene_version_id')=?`)
  function scene(version) {
    const parent = store.get(version.scene_id)
    const ids = new Set(links.all(version.id).map(row=>row.id))
    ids.add(parent.project_id)
    ids.add(version.project_id)
    const projects = [...ids].map(id=>store.get(id,'project')).filter(Boolean)
    const media = store.mediaForUrl(version.reference_url)
    return {
      id:version.id, favorite_id:parent.id, category:'scene', media_id:media?.id || null, is_washed:media?.is_washed === true,
      url:version.reference_url, title:parent.name, description:version.description || parent.description,
      prompt:version.prompt, version_no:version.version_no, project_ids:projects.map(item=>item.id),
      project_title:projects.map(item=>item.title).join('、'),
    }
  }

  function character(item) {
    const variants = store.list('character-version',item.id).flatMap(version => {
      const url = version.face_url || version.contact_sheet_url
      return url ? [{id:version.id,url,title:`第 ${version.version_no} 版`}] : []
    }).sort((a,b)=>b.title.localeCompare(a.title,'zh-CN',{numeric:true}))
    return {id:item.id,category:'character',title:item.name,url:variants[0]?.url,variants}
  }

  function page(query) {
    const {page, nextCursor} = assetKeys(store,query)
    const cache = new Map()
    const items = page.map(row=>{
      const item = store.get(row.id)
      switch (row.category) {
        case 'video': return video(item)
        case 'frame': {
          const value = frame(item,cache)
          return {...value, project_ids:value.project_id ? [value.project_id] : []}
        }
        case 'character': return character(item)
        case 'scene': return scene(item)
        default: return {id:item.id,url:item.url,title:item.name,mime_type:item.mime_type,sourceCategory:'media'}
      }
    })
    return {items,nextCursor}
  }

  // The unpaged public GET routes still support older clients.
  function list(category, projectId) {
    const items = []
    let cursor
    do {
      const result = page({category,projectId,cursor,limit:200})
      items.push(...result.items)
      cursor = result.nextCursor
    } while (cursor)
    return items
  }

  return { add, backfill, page, list }
}

module.exports = { createFrameLibrary }
