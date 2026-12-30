// Read source on demand. No generated index or absolute machine paths in git.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { studioRoutes } from '../shared/contracts/studio.mjs'
import { workbenchRoutes } from '../shared/contracts/workbench.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const topics = {
  api: /^(?:(?:legacy-)?api\.d\.ts|endpoint\.mjs|workbench\.mjs|workbench-routes\.cjs|transport\.js|story\.js|studio\.mjs|studio-entry\.cjs|server-contracts\.test\.mjs)$/,
  image: /WorkbenchImageEditor|useImage(?:Layers|Composite|Selection|Regions|Drawing|Files)|imageFilter|WorkbenchFilterDialog/i,
  jobs: /jobPolling|^jobs\.js|local-jobs|useWorkbenchJobs|useEpisodeJobs|useEpisodeExportAndCover|job-polling/i,
  film: /WorkbenchFilmEditor|useFilm(?:Playback|Captions|Retiming|History)|FilmWorkspace|FilmDialogs|useFilmSession|^editing\.js|useFilmTimelineControls|useFilmClipMutations|useEpisodeExportAndCover|^film\.cjs|film-post-jobs|film-target|film\.d\.ts/i,
  generation: /ShotGeneration|useVideoInputs|useVideoConfirmation|useShotVideoExecution|useVideoHistoryAndEdit|video-orchestrator|video-(local|cloud|recovery)|^generation\.js/i,
  storyboard: /ShotWorkspace|ShotEditor|useShotCommands|useShotDrafts|restoreShotDrafts|useFilmstripDragDrop|ShotStrip|storyboard\.cjs|segments-routes|shot-prompt|storyboard\.d\.ts/i,
  workbench: /^(?:shot-import|shot-sheet|region-edit|local-jobs|useWorkbench(?:Jobs|History)?|useAssetEditor|useAssetLibrary|useShotAssets|workbenchDocument|revisions|workbench|workbench-routes|shot-cast)\./,
  assets: /asset-index|frame-library|useAssetPages|useAssetEditor|useAssetLibrary|useShotAssets|AssetWorkspace|useAssetCatalog|useAssetBindings|AssetLibraryNav|useMediaLibraryPanel|asset-production|library-routes|^assets\.js/i,
  script: /ScriptWorkspace|useScriptEditor|creative-script|creative-direction|episodes-routes|script\.d\.ts/i,
  home: /^(QuickHomeView|HomeCreation|HomeProjects|HomeResourcePicker|QuickGenerator|QuickConversation|useCreativeResources|useProjectCover|useHomeAttachments)\./,
  projects: /HomeProjects|QuickHomeView|ProjectDetailView|projects-and-quick|project-reads|domain\.cjs|store\.cjs|^projects\.js|store-domain/i,
  studio: /compose(?:Session|Film|Shots)|^ports\.d\.ts|episodeChanges|studio-jobs|StudioView|^useStudio\.js|^studio\.mjs|useWorkbench\.js|workbenchDocument|shot-cast|useStudioSession|useEpisodeLoad|studio\.d\.ts|studio-bindings|studio-entry/i,
  assistant: /tool-guide|agent-context|project-research-reads|context-budget|cache-usage|agent-project-research|^prompt\.cjs|CreativeAgent\.vue|creative-agent\.cjs|turn-planner|action-builder|^executor\.cjs|creative-agent-.*test|agent\.d\.ts/i,
  stage: /useStage(?:Timeline|Selection)|StageEditor|^stage\.js|useStageDelivery|^viewport\.js|^executors\.cjs|^engine\.py|^shot\.v2|stage-contract|stage\.d\.ts/i,
}
const desktopMap = [
  ['core', '启动、HTTP 服务、存储、任务与备份', ['main.cjs', 'server.cjs', 'server-route.cjs', 'server-upload.cjs', 'server-vision.cjs', 'server-notify.cjs', 'domain.cjs', 'store.cjs', 'storage.cjs', 'storage-worker.cjs', 'project-cleanup.cjs', 'local-credentials.cjs', 'provider-keys.cjs', 'local-jobs.cjs', 'media-scheduler.cjs', 'studio-jobs.cjs', 'workspace-archive.cjs', 'windows-updates.cjs', 'machine-defaults.cjs', 'machine-defaults.mac.cjs', 'machine-defaults.mac.example.cjs', 'revisions.cjs', 'production-rules.cjs', 'episode-navigation.cjs', 'history-overview.cjs', 'history-search.cjs', 'ai-usage.cjs', 'model-pricing.cjs', 'project-reads.cjs', 'project-aspect-ratio.cjs', 'project-research-reads.cjs', 'subtitle-cues.cjs']],
  ['generation', '模型接入与视频生成', ['ai.cjs', 'cloud-h3.cjs', 'cloud-reference.cjs', 'comfy-image.cjs', 'h3-prompt.cjs', 'local-h3.cjs', 'minimax-context-ir.cjs', 'video-upscale.cjs', 'video-style.mjs', 'vgenv-model.mjs']],
  ['film', '剪辑、导出、配乐、字幕与转场', ['film.cjs', 'film-export.cjs', 'film-media.cjs', 'film-plan.cjs', 'film-preview.cjs', 'film-subtitle.cjs', 'film-takes.cjs', 'film-tools.cjs', 'film-adjustment-render.cjs', 'film-adjustment.mjs', 'film-caption-ass.cjs', 'film-encoder.cjs', 'film-export-cache.cjs', 'film-export-clips.cjs', 'film-grade-render.cjs', 'film-light-cut.cjs', 'film-post-render.cjs', 'film-proxy.cjs', 'film-rife-remote.cjs', 'film-rife.cjs', 'film-sound-evidence.cjs', 'film-sound-plan.cjs', 'film-sound-synth.cjs', 'film-soundtrack.cjs', 'film-speech-cues.cjs', 'film-speech.cjs', 'film-subtitle-alignment.cjs', 'film-text-layers.mjs', 'film-timeline-captions.cjs', 'film-transcription.cjs', 'film-transform.mjs', 'film-transitions.cjs', 'film-captions.mjs', 'film-filter.mjs', 'film-grade.mjs', 'film-look.mjs', 'film-post.mjs', 'film-shot-participation.mjs', 'film-storyboard.mjs', 'film-target.mjs', 'film-tracks.mjs']],
  ['assistant', '创作 Agent 与工具', ['creative-agent.cjs', 'agent-episode-cover.cjs', 'agent-film-appearance.cjs', 'agent-film-production.cjs', 'agent-film-review.cjs', 'agent-photo-research.cjs', 'agent-project-research.cjs', 'agent-scene-archive.cjs', 'agent-scene-revision.cjs', 'agent-shot-image.cjs', 'agent-shot-looks.cjs', 'agent-shot-post.cjs', 'agent-shot-preflight.cjs', 'agent-shot-timing.cjs', 'agent-video-review.cjs', 'estimate-tokens.mjs']],
  ['storyboard', '剧本、分镜、镜头提示词与导入', ['creative-script.cjs', 'storyboard.cjs', 'shot-continuity-review.cjs', 'shot-environment.cjs', 'shot-image-mention.mjs', 'shot-import.cjs', 'shot-numbers.mjs', 'shot-prompt.cjs', 'shot-props.cjs', 'shot-sheet.cjs', 'prompt-mentions.mjs']],
  ['content', '资产库、角色、场景、道具与图片编辑', ['asset-index.cjs', 'frame-library.cjs', 'character-duplicates.cjs', 'character-sheet.cjs', 'character-reference.mjs', 'cast-references.cjs', 'scene-images.cjs', 'scene-layout.cjs', 'comic.cjs', 'region-edit.cjs', 'style-presets.cjs']],
]
const [topic, detail] = process.argv.slice(2)
if (!topic || topic === '--help') {
  console.log('npm run locate -- map [ios]                           按领域列出 desktop/（含子目录）或 iOS 模块\n' +
    'npm run locate -- styles                              按级联顺序列出 src/styles/*.css 体积与 !important\n' +
    'npm run locate -- <.类|#id|--变量> [--css]            定位 CSS 选择器或自定义属性\n' +
    'npm run locate -- <主题|符号> [--deps|--focus|--css]  主题: ' + Object.keys(topics).join(' · '))
  process.exit()
}
function listIos() {
  const repoRoot = resolve(root, '..')
  const groups = new Map()
  for (const base of ['FrameMark', 'FrameMarkLiveActivity']) {
    const abs = join(repoRoot, 'ios', base)
    if (!existsSync(abs)) continue
    for (const rel of readdirSync(abs, { recursive: true })) {
      const norm = rel.replaceAll('\\', '/')
      if (!norm.endsWith('.swift')) continue
      const full = join(abs, norm)
      const text = readFileSync(full, 'utf8')
      const lines = text.split('\n').length - Number(!text.endsWith('\n'))
      const bytes = Buffer.byteLength(text)
      const area = base === 'FrameMark' ? norm.split('/')[0] : base
      if (!groups.has(area)) groups.set(area, [])
      groups.get(area).push({ path: `ios/${base}/${norm}`, lines, bytes })
    }
  }
  for (const [area, items] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    items.sort((a, b) => b.lines - a.lines)
    const totalLines = items.reduce((n, item) => n + item.lines, 0)
    const totalKiB = (items.reduce((n, item) => n + item.bytes, 0) / 1024).toFixed(1)
    console.log(`${area.padEnd(22)} ${String(items.length).padStart(2)} 文件  ${String(totalLines).padStart(4)} 行  ${totalKiB.padStart(5)} KiB`)
    for (const item of items.slice(0, detail === '--deps' ? items.length : 3)) {
      const flag = item.lines > 500 ? '  [!>500]' : ''
      console.log(`  ${item.path}  ${item.lines} 行  ${(item.bytes / 1024).toFixed(1)} KiB${flag}`)
    }
  }
}
if (topic === 'ios' || (topic === 'map' && detail === 'ios')) {
  listIos()
  process.exit()
}
if (topic === 'styles') {
  const entry = readFileSync(join(root, 'src', 'styles.css'), 'utf8')
  const imports = [...entry.matchAll(/@import\s+['"]\.\/styles\/([^'"]+)['"]\s*;/g)].map(match => match[1])
  for (const name of imports) {
    const file = join(root, 'src', 'styles', name)
    if (!existsSync(file)) continue
    const text = readFileSync(file, 'utf8')
    const lines = text.split('\n').length - Number(!text.endsWith('\n'))
    const kib = (Buffer.byteLength(text) / 1024).toFixed(1)
    const imp = (text.match(/!important/g) || []).length
    const rules = (text.match(/\{/g) || []).length
    console.log(`src/styles/${name.padEnd(22)} ${String(lines).padStart(4)} 行  ${kib.padStart(5)} KiB  ${String(rules).padStart(4)} 块${imp ? `  !important:${imp}` : ''}`)
  }
  process.exit()
}
if (topic === 'map') {
  const present = readdirSync(join(root, 'desktop'), { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:cjs|mjs)$/.test(entry.name)).map(entry => entry.name).sort()
  const listed = new Set(desktopMap.flatMap(([, , names]) => names))
  for (const [key, label, names] of desktopMap) {
    console.log(`${key.padEnd(10)} ${label}（${names.length}）`)
    let line = '  '
    for (const name of names) {
      if (line.length + name.length > 110) { console.log(line.trimEnd()); line = '  ' }
      line += name + ' '
    }
    if (line.trim()) console.log(line.trimEnd())
  }
  const missing = present.filter(name => !listed.has(name))
  if (missing.length) console.log('未归类 ' + missing.join(' '))
  const stale = [...listed].filter(name => !present.includes(name))
  if (stale.length) console.log('已不存在 ' + stale.join(' '))
  const dirs = readdirSync(join(root, 'desktop'), { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name !== '__pycache__').map(entry => entry.name).sort()
  console.log('子目录')
  for (const dir of dirs) {
    const abs = join(root, 'desktop', dir)
    const items = readdirSync(abs, { recursive: true })
      .map(name => join(abs, name))
      .filter(full => /\.(?:cjs|mjs|js|py|d\.ts)$/.test(full))
    const bytes = items.reduce((sum, full) => sum + readFileSync(full).byteLength, 0)
    console.log(`  ${(dir + '/').padEnd(18)} ${String(items.length).padStart(2)} 文件  ${(bytes / 1024).toFixed(1).padStart(6)} KiB`)
  }
  process.exit()
}
const match = Object.hasOwn(topics, topic) && topics[topic]
const cssFiles = existsSync(join(root, 'src', 'styles'))
  ? readdirSync(join(root, 'src', 'styles')).filter(name => name.endsWith('.css')).sort().map(name => 'src/styles/' + name)
  : []
const files = ['src','desktop','shared','tests'].flatMap(dir =>
  readdirSync(join(root,dir), { recursive:true }).map(file => [dir,file.replaceAll('\\','/')].join('/')))
  .filter(file => /\.(?:vue|[mc]?js|ts|py|schema\.json)$/.test(file)).sort()
const cssQuery = detail === '--css' || /^[.#]|^--/.test(topic)
if (detail === '--focus' || cssQuery) {
  const { locateSymbol } = await import('./locate-symbol.mjs')
  if (!locateSymbol(root, files, topic, { ...studioRoutes, ...workbenchRoutes }, { cssFiles, cssOnly: cssQuery })) {
    console.error((cssQuery ? '未找到样式 ' : '未找到符号 ') + topic)
    process.exitCode = 1
  }
  process.exit()
}
const filesByPath = new Set(files)
if (topic === 'api') {
  for (const [key,{method,path}] of Object.entries({...studioRoutes,...workbenchRoutes})) console.log(key, method, '/api/story/' + path)
}
let hits = 0
for (const file of files) {
  if (match && !match.test(basename(file)) && !(topic === 'api' && file.startsWith('src/api/'))
    && !(topic === 'workbench' && file === 'src/studio/workbench/types.d.ts')) continue
  const source = readFileSync(join(root,file), 'utf8')
  const lines = source.split('\n')
  const definitions = []
  if (topic === 'api' && file === 'shared/types/api.d.ts') {
    for (const [i, line] of lines.entries()) {
      const name = line.match(/^export interface (\w+Api)\b/)?.[1]
      if (name) console.log(file + ':' + (i + 1), name)
    }
    continue
  }
  if (!match) {
    for (const [i,line] of lines.entries()) {
      if (line.includes(topic) && (line.includes('storyApi.' + topic + '(') || /^\s*(?:export\s+)?(?:async\s+)?(?:function |class |const |type |interface |def |[\w$]+\s*[:(])/.test(line))
        && line.split(/[^\w$]+/).includes(topic)) definitions.push(i+1)
    }
    if (!definitions.length && !basename(file).includes(topic)) continue
  }
  const location = definitions.length ? ':' + definitions.slice(0,5).join(',') : ''
  const size = (Buffer.byteLength(source) / 1024).toFixed(1)
  console.log(file + location, lines.length - Number(!lines.at(-1)) + ' 行', size + ' KiB')
  if (detail === '--deps') {
    const deps = new Set()
    for (const [,id] of source.matchAll(/(?:from\s*|(?:import|require)\(\s*)['"]([@.][^'"]+)['"]/g)) {
      const dep = id.startsWith('@/') ? 'src/' + id.slice(2) : relative(root,resolve(root,dirname(file),id)).replaceAll('\\','/')
      if (filesByPath.has(dep)) deps.add(dep)
      else if (filesByPath.has(dep + '.d.ts')) deps.add(dep + '.d.ts')
    }
    if (deps.size) console.log('  → ' + [...deps].join('  '))
  }
  hits++
}
if (!hits) {
  console.error('未找到模块或符号 ' + topic)
  process.exitCode = 1
}
