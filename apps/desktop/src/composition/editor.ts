import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"

import { EDITOR_ORIGIN_SWITCH, type FileUse, type HostEvent, type LinkEvent } from "@workbench/contracts"
import { currentChannel } from "@workbench/packaging/channel"
import { currentLayout } from "@workbench/packaging/install"
import { landingOf } from "@workbench/products"
import { looksAt } from "@workbench/products/benevox-looks"
import { COPIED_ENCODERS, SOUND_PARTS_AT_ONCE } from "@workbench/video-engine"
import { app, powerMonitor, shell, type BrowserWindow } from "electron"

import { AgentLooks } from "../application/editor/agent-looks.ts"
import { AgentSight } from "../application/editor/agent-sight.ts"
import { MadeSounds } from "../application/editor/made-sounds.ts"
import { AgentTabs } from "../application/editor/agent-tabs.ts"
import { VideoAgentTools } from "../application/editor/agent-tools.ts"
import { AgentWork } from "../application/editor/agent-work.ts"
import { CopiedRecordings } from "../application/editor/copied-recordings.ts"
import { Copies } from "../application/editor/copies.ts"
import { EditorComments } from "../application/editor/editor-comments.ts"
import { ExportFault } from "../application/editor/export-fault.ts"
import { ExportFolders } from "../application/editor/export-folders.ts"
import { ExportPace } from "../application/editor/export-pace.ts"
import { Exports } from "../application/editor/exports.ts"
import { KeptParts } from "../application/editor/kept-parts.ts"
import { LineUps } from "../application/editor/line-ups.ts"
import { LocalFiles } from "../application/editor/local-files.ts"
import { MakingAhead } from "../application/editor/making-ahead.ts"
import { PersonCutting } from "../application/editor/person-cutting.ts"
import type { PersonTools } from "../application/editor/person-tools.ts"
import type { WantedPage } from "../application/editor/page-open.ts"
import { ProgramPages } from "../application/editor/program-pages.ts"
import { Sample } from "../application/editor/sample.ts"
import { Transcriptions } from "../application/editor/transcriptions.ts"
import { VideoTools } from "../application/editor/video-tools.ts"
import { VideoToolsRow } from "../application/editor/video-tools-row.ts"
import { VoiceCleaning } from "../application/editor/voice-cleaning.ts"
import { WorkbenchUpdate } from "../application/editor/workbench-update.ts"
import { SceneFolder } from "../application/editor/scene-folder.ts"
import { SceneWindows } from "../application/editor/scene-windows.ts"
import type { Updates } from "../application/updates.ts"
import { CachedCopies } from "../infrastructure/editor/cached-copies.ts"
import { ProgramWindows } from "../infrastructure/editor/closed-window.ts"
import { PhotoWindow } from "../infrastructure/editor/photo-window.ts"
import { FoundersFolders } from "../infrastructure/editor/computer-folders.ts"
import { DrawingPages } from "../infrastructure/editor/drawing-pages.ts"
import { EngineProcess } from "../infrastructure/editor/engine-process.ts"
import { ExportFiles } from "../infrastructure/editor/export-store.ts"
import { FileListStore } from "../infrastructure/editor/file-list-store.ts"
import { chooseFile, chooseFolder } from "../infrastructure/editor/file-window.ts"
import { HabitsFile } from "../infrastructure/editor/habits-file.ts"
import { HeardWordsStore } from "../infrastructure/editor/heard-words-store.ts"
import { bringSample } from "../infrastructure/editor/kept-sample.ts"
import { localDisk } from "../infrastructure/editor/local-disk.ts"
import { LookFiles } from "../infrastructure/editor/look-files.ts"
import { MediaAddress } from "../infrastructure/editor/media-address.ts"
import { ExportRows } from "../infrastructure/editor/export-rows.ts"
import { SavedPictures } from "../infrastructure/editor/saved-pictures.ts"
import { LocalSightFiles } from "../infrastructure/editor/sight-files.ts"
import { ProductProjects } from "../infrastructure/editor/member-projects.ts"
import { MemberWork } from "../infrastructure/editor/member-work.ts"
import { MadeFiles } from "../infrastructure/editor/made-files.ts"
import { MemberScenes } from "../infrastructure/editor/member-scenes.ts"
import { SceneCodeStore } from "../infrastructure/editor/scene-code-store.ts"
import { PersonFiles } from "../infrastructure/editor/person-place.ts"
import { SceneCopies } from "../infrastructure/editor/scene-copies.ts"
import { personTools } from "../infrastructure/editor/signed-person-tools.ts"
import { hasGraphicsChip, SceneScreens } from "../infrastructure/editor/scene-window.ts"
import { SqlitePartStore } from "../infrastructure/editor/part-store.ts"
import { partsMaker } from "../infrastructure/editor/parts-maker.ts"
import { PastedPictures } from "../infrastructure/editor/pasted-files.ts"
import { ProjectPages } from "../infrastructure/editor/project-pages.ts"
import { ProjectPictures } from "../infrastructure/editor/project-pictures.ts"
import { RecordingCache } from "../infrastructure/editor/recording-cache.ts"
import { readOffered, SignedVideoToolsFolder } from "../infrastructure/editor/signed-video-tools.ts"
import { ownSession } from "../infrastructure/own-session.ts"
import { safeCause } from "../infrastructure/safe-cause.ts"
import { SignedDownload } from "../infrastructure/signed-download.ts"
import type { SignedInSite } from "../infrastructure/views/realm-memberships.ts"
import type { RealmViews, SiteLink } from "../infrastructure/views/realm-view.ts"
import { EditorLinkDesk } from "../presentation/editor-link.ts"
import { addDropped, addDroppedFor, answerAgents, answerCamera, answerExports, answerFiles, answerMoments, answerParts, answerPrograms, answerRecordings, answerScenes, answerTools, answerVoice, answerWords, askedStretches } from "./editor-answers.ts"
import { EditorConsole, type ConsoleParts } from "./editor-console.ts"

/** What the video editor keeps, in the app data folder. The packages' removal hooks name both. */
const VIDEO_FOLDER = "video"
const TOOLS_FOLDER = "tools"
/** The download goes to its own release host with nothing of any sign-in. */
const TOOLS_PARTITION = "video-tools"
/** The built preload of the pages that edit videos, and of the windows in which their programs run. */
const PRELOAD_FOLDER = join(import.meta.dirname, "..", "editor-preload")

interface EditorParts {
  /** The app data folder. */
  readonly data: string
  /** True while the product confirms the member. */
  readonly admits: (product: string) => boolean
  readonly publish: (event: HostEvent) => void
  /** Missing in a copy that can't update itself. */
  readonly updates: Updates | undefined
  /** The computer's own windows for choosing a file open over it. */
  readonly window: BrowserWindow
  /** Who is signed in to each product. */
  readonly sites: readonly SignedInSite[]
}

/** What agents do with the videos of this computer. */
export interface AgentVideos {
  /** Missing in a copy without the signed list of the video tools. */
  readonly tools: VideoAgentTools | undefined
  /** The address that is opened when an agent needs a page and none of that kind is open. */
  readonly projectPage: (page: WantedPage) => string
  /** Hears what each of them asked the product. */
  readonly work: AgentWork
}

/** What the window makes after the video editor, which then follows it. */
interface Surroundings extends ConsoleParts {
  readonly views: Pick<RealmViews, "page">
}

export interface Editor {
  /** The link that the pages of each product get. Only the product that edits videos has one. */
  readonly links: ReadonlyMap<string, SiteLink>
  /** Missing in a copy without the signed list of the video tools. */
  readonly tools: VideoTools | undefined
  readonly toolsRow: VideoToolsRow | undefined
  readonly exports: Exports
  readonly agents: AgentVideos
  /** Knows the agents in the tabs of the console, and who used a page last, from now on. */
  follow(parts: Surroundings): void
  /** Hears every change of who is signed in to a site. */
  memberChanged(): void
  /** Hears every change of Workbench's own updates. */
  updateChanged(): void
  dispose(): Promise<void>
}

/** The video editor's part of this computer. It works while the window is there, and ends with it. */
export async function openEditor({ data, admits, publish, updates, window, sites }: EditorParts): Promise<Editor> {
  const site = sites.find(({ product }) => product.videos)
  if (!site?.product.videos) throw new Error("No product edits videos")
  const { product, product: { videos } } = site
  const lookPages = looksAt(product)
  const isMember = () => admits(product.id)
  const folder = join(data, VIDEO_FOLDER)
  const habits = new HabitsFile(folder)
  const tell = (event: LinkEvent) => {
    desk.tell(event)
    if (event.kind === "exports") agentTools.exportsChanged()
    if (event.kind === "words") agentTools.wordsChanged()
  }
  const engine: EngineProcess = new EngineProcess({
    entry: join(import.meta.dirname, "..", "engine", "engine.js"),
    tools: async () => toolsFolder?.installedFolder(),
  })
  const cache = new RecordingCache(folder, engine)
  void cache.trim().catch((error: unknown) => console.error(`making room in the video editor's cache failed: ${safeCause(error)}`))
  const copies = new Copies({ engine, folders: new CachedCopies(cache), tell, isWriting: () => transcriptions.isWriting, changed: () => ahead.look(), failed: error => console.error(`copying a recording failed: ${safeCause(error)}`) })
  const words = new HeardWordsStore(fingerprint => cache.folderOf(fingerprint))
  const transcriptions: Transcriptions = new Transcriptions({
    engine, tell, words,
    sounds: cache,
    began: () => ahead.look(),
    rested: () => {
      copies.goOn()
      ahead.look()
      agentTools.wordsChanged()
    },
    failed: error => console.error(`writing words down failed: ${safeCause(error)}`),
  })
  const voices = new VoiceCleaning({ voices: cache, tell, changed: () => ahead.look(), failed: error => console.error(`cleaning a voice failed: ${safeCause(error)}`) })
  const release = async () => {
    await Promise.all([ahead.stopAll(), copies.stop(), transcriptions.stopAll(), voices.stopAll(), lineUps.stopAll(), madeSounds.stopAll()])
    await engine.stop()
  }
  const lookFiles = new LookFiles({ folder, now: () => Date.now() })
  const untrimmed = (error: unknown) => console.error(`making room among the files of looks failed: ${safeCause(error)}`)
  void lookFiles.trim().catch(untrimmed)
  const files = new LocalFiles({ list: new FileListStore(folder), disk: localDisk, pasted: new PastedPictures(folder), looks: lookFiles, engine, newId: randomUUID, now: () => Date.now(), changed: () => tell({ kind: "files" }), untrimmed })
  const lineUps = new LineUps({ files, engine, changed: () => ahead.look() })
  const madeSounds = new MadeSounds({ files, engine, voices, store: cache, failed: error => console.error("Making or measuring a sound failed: " + safeCause(error)) })
  const sample = new Sample({
    files, words,
    bring: async () => {
      const installed = await toolsFolder?.installedFolder()
      return installed === undefined ? undefined : bringSample(folder, installed)
    },
    keepLevels: (recording, track, levels) => cache.keepLevels(recording, track, levels),
  })
  const computer = new FoundersFolders({
    videos: videosFolder(),
    choose: () => chooseFolder(window, "Choose a folder for your videos"),
    reveal: file => shell.showItemInFolder(file),
    open: path => shell.openPath(path),
  })
  const drawing = new DrawingPages()
  /** What keeps the pages awake while an export is made. */
  let restAfterExports: (() => void) | undefined
  /** What keeps them awake while an agent works on a look. */
  let restAfterLooks: (() => void) | undefined
  let views: Surroundings["views"] | undefined
  const guardOf = (view: object) => {
    const page = views?.page(product.id)
    return page?.contents === view ? page.guard : undefined
  }
  const pages = new ProjectPages({ projectPage: videos.projectPage, isPage: address => address.origin === product.origin && landingOf(product, address) === "content" }, view => guardOf(view)?.isMovedByAgent ?? false)
  const folders: ExportFolders = new ExportFolders({ computer, habits, newId: randomUUID, promised: path => exports.underWay(path) })
  const kept = new KeptParts({
    store: new SqlitePartStore(folder),
    maker: async () => partsMaker(await engine.toolsFolder()),
    isNeeded: () => exports.isRunning,
    now: () => Date.now(),
    cleared: () => ahead.stop(),
    partsCleared: keys => exports.partsCleared(keys),
    changed: () => row?.changed(),
  })
  const copied = new CopiedRecordings({ recordings: files, indexes: cache, kept, encodersAtMost: COPIED_ENCODERS })
  const store = new ExportFiles(folder)
  // Whatever somebody waits for goes first.
  const ahead = new MakingAhead({
    engine, kept, copied,
    isBusy: () => exports.isRunning || transcriptions.isWriting || voices.isCleaning || lineUps.isListening || looks.isLooking || sight.isLooking || work.isGoing || copies.isForWatching,
    freeBytes: () => store.freeBytes(),
    tell: (page, event) => desk.tell(event, page),
    // The copy in full size was made for its pictures alone, unless an export or an agent needs it now.
    rested: () => {
      if (exports.isRunning || looks.isLooking || sight.isLooking) return
      copies.leave("Full")
      copies.leave("Hdr")
    },
    failed: error => console.error(`making parts of a video ahead failed: ${safeCause(error)}`),
  })
  const exports: Exports = await Exports.open({
    engine, tell, voices, kept, copied, madeSounds,
    pace: new ExportPace({ habits, soundPartsAtOnce: SOUND_PARTS_AT_ONCE }),
    store,
    files: computer,
    recordings: files,
    folderAt: id => folders.at(id),
    changed: isRunning => {
      if (isRunning) restAfterExports ??= drawing.need()
      else {
        restAfterExports?.()
        restAfterExports = undefined
        copies.leave("Full")
        copies.leave("Hdr")
      }
      ahead.look()
    },
    makeWay: () => ahead.makeWay(),
    failed: error => console.error(`an export had a fault: ${error instanceof ExportFault ? error.message : safeCause(error)}`),
  })
  const consoleTabs = new EditorConsole()
  const reports = new MemberWork({ site, lookService: lookPages.service, over: runId => work.over(runId), failed: error => console.error(`telling Benevox of an agent's work failed: ${safeCause(error)}`) })
  const work: AgentWork = new AgentWork({
    reports, pages,
    changed: () => {
      agentTabs.workChanged()
      ahead.look()
      // The page shows what the agent makes, and tries its programs, also while nobody sees it.
      if (work.isOnLook) restAfterLooks ??= drawing.need()
      else {
        restAfterLooks?.()
        restAfterLooks = undefined
      }
    },
  })
  pages.watch(() => work.pagesMoved())
  const agentTabs: AgentTabs = new AgentTabs({ console: consoleTabs, work, changed: () => tell({ kind: "agents" }) })
  const looks = new AgentLooks({ tell, newId: randomUUID, changed: () => ahead.look() })
  const disk = new LocalSightFiles(folder)
  const stills = new SavedPictures(disk, folders, computer)
  const sight = new AgentSight({
    tell, newId: randomUUID, changed: () => ahead.look(), disk, recordings: files, engine, voices, madeSounds,
    failed: error => console.error("Inspecting the video failed: " + safeCause(error)),
  })
  const memberScenes = new MemberScenes(site)
  const code = new SceneCodeStore(folder, memberScenes)
  void code.trim().catch((error: unknown) => console.error("Making room for code failed: " + safeCause(error)))
  const sceneFolder = new SceneFolder({ disk: new MadeFiles(folder), studio: memberScenes, files, isOpen: projectId => pages.isOpen({ projectId }), failed: error => console.error("Following up on the folder failed: " + safeCause(error)) })
  // Opening the tools checks for a running cut before its controller can exist.
  const active: { cutting?: PersonCutting } = {}
  const { tools, row, toolsFolder, models } = await openTools({ folder, habits, kept, isMember, isNeeded: () => exports.isRunning || active.cutting?.inUse === true, publish, tell, release, cutting: () => active.cutting })
  const place = new PersonFiles(folder, disk)
  const failedCut = (error: unknown) => console.error("Cutting a person out failed: " + safeCause(error))
  await place.trim().catch(failedCut)
  const people = new PersonCutting({ tools: models, files, folder: sceneFolder, place, engine, newId: randomUUID, tell, failed: failedCut })
  active.cutting = people
  const agentTools = new VideoAgentTools({
    take: new SceneCopies(files, code), people,
    rows: new ExportRows(files),
    folder: sceneFolder,
    files, transcriptions, exports, looks, sight, pages, work, tell, photos: new PhotoWindow(),
    keepAwake: () => drawing.need(),
    projects: new ProductProjects(site),
    plans: videos.plans,
    newId: randomUUID,
    failed: error => console.error(`an agent's work on a video failed: ${safeCause(error)}`),
  })
  const stretches = askedStretches(exports, ahead)
  const media = new MediaAddress({ origin: product.origin, admits: isMember, files, cache, copies, copied, voices, madeSounds, exports: stretches, looks, sight, stills, ahead, pictures: new ProjectPictures(folder) })
  const update = updates && new WorkbenchUpdate({ updates, restart: () => publish({ type: "restartWanted" }) })
  const programs = new ProgramPages({ windows: new ProgramWindows(PRELOAD_FOLDER), tell: (page, event) => desk.tell(event, page) })
  const screens = new SceneScreens(PRELOAD_FOLDER)
  const scenes = new SceneWindows({ host: screens, files, code, tell: (page, event) => desk.tell(event, page) })
  let account = memberScenes.account
  const stopWatching = site.access.watch(() => {
    scenes.dispose()
    if (memberScenes.account !== account) {
      account = memberScenes.account
      void people.stopAll()
    }
  })
  const hand = (...handed: Parameters<EditorLinkDesk["hand"]>) => desk.hand(...handed)
  const choose = (...asked: [title: string, use: FileUse]) => chooseFile(window, ...asked)
  const desk = new EditorLinkDesk({
    knowsScenes: view => scenes.knowsScenes(view),
    origin: product.origin,
    admits: isMember,
    workbench: app.getVersion(),
    hasChip: hasGraphicsChip,
    freeBytes: () => screens.room().freeBytes,
    place: () => habits.place(),
    isFoundersTurn: view => {
      const guard = guardOf(view)
      return guard !== undefined && !guard.isUsedByAgent
    },
    media: {
      open: view => {
        // A page that came anew draws what the one before it left. It hears of it after its answer.
        setImmediate(() => {
          exports.pageCame()
          agentTools.pageCame()
          looks.pageCame()
          sight.pageCame()
        })
        return media.open(view)
      },
      close: view => {
        media.close(view)
        ahead.left(view)
        programs.left(view)
        scenes.left(view)
        // The project that was watched is gone with its page.
        copies.leave("Play")
        lineUps.stop()
      },
    },
    tools: () => tools?.state,
    abilities: {
      // Without the tools' programs nothing here can open a recording.
      ...tools && row && {
        tools: answerTools(tools, row),
        recordings: answerRecordings(files, copies, sample, choose),
        words: answerWords(files, transcriptions),
        exports: answerExports(exports, stretches, folders, agentTools, hand, stills),
        files: answerFiles(files, choose),
        camera: answerCamera(lineUps),
        voice: answerVoice(files, voices),
        moments: answerMoments(looks),
        mix: { "sounds.make": order => madeSounds.make(order), "sounds.measure": order => madeSounds.measure(order) },
        parts: answerParts(kept, exports, ahead, sceneFolder, people),
        // Nothing is asked for it: the page hands a file of a look to the media address.
        looks: {},
      },
      agents: answerAgents(agentTabs, new EditorComments()),
      programs: answerPrograms(programs, hand),
      scenes: answerScenes(scenes, hand, sight, people),
      ...update && { update: { "workbench.update": async () => ({ ok: true, value: { isUpdating: await update.begin() } }) } },
    },
    ...tools && { takeDropped: dropped => addDropped(files, dropped), takeDroppedFor: (dropped, use) => addDroppedFor(files, dropped, use) },
    failed: error => console.error(`answering a page of the video editor failed: ${safeCause(error)}`),
  })
  // Meanwhile a file may have been moved, or a picture changed in another program.
  const cameBack = () => tell({ kind: "files" })
  window.on("focus", cameBack)
  const sleeps = () => exports.sleeps()
  const wakes = () => {
    exports.wakes()
    ahead.askAgain()
  }
  powerMonitor.on("suspend", sleeps).on("resume", wakes)
  const link: SiteLink = {
    preload: join(PRELOAD_FOLDER, "editor.cjs"),
    switches: [`${EDITOR_ORIGIN_SWITCH}=${product.origin}`],
    attach: contents => {
      // Not before: the browser storage of a product that this member never opens isn't even touched.
      media.serve(contents.session)
      pages.attach(contents)
      drawing.attach(contents)
      desk.attach(contents)
    },
  }
  return {
    links: new Map([[product.id, link]]),
    tools,
    toolsRow: row,
    exports,
    agents: { tools: tools && agentTools, projectPage: page => "projectId" in page ? videos.projectPage(page.projectId) : lookPages.page, work },
    follow: parts => {
      views = parts.views
      consoleTabs.follow(parts)
    },
    memberChanged: () => {
      if (!isMember()) {
        scenes.dispose()
        void people.stopAll()
      }
      desk.memberChanged()
      row?.changed()
    },
    updateChanged: () => update?.changed(),
    dispose: async () => {
      window.off("focus", cameBack)
      powerMonitor.off("suspend", sleeps).off("resume", wakes)
      agentTabs.dispose()
      work.dispose()
      reports.stop()
      consoleTabs.dispose()
      media.stop()
      stopWatching()
      scenes.dispose()
      await programs.dispose()
      await Promise.all([tools?.dispose(), models?.dispose(), people.stopAll(), exports.dispose()])
      await release()
      await kept.dispose()
    },
  }
}

/** The member's own folder for videos. The system names none for a member who has no such folder. */
function videosFolder(): string {
  try {
    return app.getPath("videos")
  } catch {
    return join(homedir(), "Videos")
  }
}

interface ToolsParts {
  readonly cutting: () => PersonCutting | undefined
  readonly folder: string
  readonly habits: HabitsFile
  readonly kept: KeptParts
  readonly isMember: () => boolean
  readonly isNeeded: () => boolean
  readonly publish: (event: HostEvent) => void
  readonly tell: (event: LinkEvent) => void
  /** Ends what runs in the folder of the tools. */
  readonly release: () => Promise<void>
}

async function openTools({ folder, habits, kept, isMember, isNeeded, publish, tell, release, cutting }: ToolsParts): Promise<{ readonly tools?: VideoTools, readonly row?: VideoToolsRow, readonly toolsFolder?: SignedVideoToolsFolder, readonly models?: PersonTools | undefined }> {
  // Packaging puts the list into the program, where its integrity check covers it.
  const offered = await readOffered(import.meta.dirname)
  if (!offered) return {}
  // Its browser storage is made with the first download, and never for a member who edits no videos.
  const host = { fetch: (url: string, { signal }: { signal: AbortSignal }) => ownSession(TOOLS_PARTITION).fetch(url, { signal, credentials: "omit", cache: "no-store" }) }
  const download = new SignedDownload({ layout: currentLayout(currentChannel), ...host })
  const toolsFolder = new SignedVideoToolsFolder({ offered, folder: join(folder, TOOLS_FOLDER), download, release })
  const tools = await VideoTools.open({
    source: toolsFolder,
    isNeeded,
    changed: state => {
      tell({ kind: "tools", state })
      row.changed()
    },
    failed: (step, error) => console.error(`video tools ${step} failed: ${safeCause(error)}`),
  })
  const models = await personTools({
    program: import.meta.dirname, folder, download, host,
    isNeeded: () => cutting()?.inUse === true,
    release: async () => cutting()?.stopAll(),
    changed: state => {
      tell({ kind: "personTools", ...state })
      row.changed()
      cutting()?.toolsChanged(state)
    },
    failed: (step, error) => console.error("person tools " + step + " failed: " + safeCause(error)),
  })
  const row = await VideoToolsRow.open({
    people: models,
    tools, kept, publish,
    asked: habits,
    admits: isMember,
    failed: error => console.error(`the video editor's rows in Settings failed: ${safeCause(error)}`),
  })
  return { tools, row, toolsFolder, models }
}
