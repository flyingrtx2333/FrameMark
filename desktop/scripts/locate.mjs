// Read source on demand. No generated index or absolute machine paths in git.
import { readdirSync, readFileSync } from 'node:fs'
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
const [topic, detail] = process.argv.slice(2)
if (!topic || topic === '--help') {
  console.log('npm run locate -- <模块名或函数名> [--deps | --focus]\n' + Object.keys(topics).join(' · '))
  process.exit()
}
const match = Object.hasOwn(topics, topic) && topics[topic]
const files = ['src','desktop','shared','tests'].flatMap(dir =>
  readdirSync(join(root,dir), { recursive:true }).map(file => [dir,file.replaceAll('\\','/')].join('/')))
  .filter(file => /\.(?:vue|[mc]?js|ts|py|schema\.json)$/.test(file)).sort()
if (detail === '--focus') {
  const { locateSymbol } = await import('./locate-symbol.mjs')
  if (!locateSymbol(root,files,topic,{...studioRoutes,...workbenchRoutes})) {
    console.error('未找到符号 '+topic)
    process.exitCode=1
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
