import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"

import { COPY_PART_MS, EDITOR_ORIGIN_SWITCH, type Answer, type DroppedFile, type HostEvent, type LinkEvent, type LocalRecording, type Transcription, type VideoExport } from "@workbench/contracts"
import { currentChannel } from "@workbench/packaging/channel"
import { currentLayout } from "@workbench/packaging/install"
import { app, shell, type BrowserWindow, type MessagePortMain } from "electron"

import { VideoAgentTools } from "../application/editor/agent-tools.ts"
import { Copies } from "../application/editor/copies.ts"
import { ExportFolders } from "../application/editor/export-folders.ts"
import { Exports } from "../application/editor/exports.ts"
import { LocalFiles, type LocalFile } from "../application/editor/local-files.ts"
import { Sample } from "../application/editor/sample.ts"
import { Transcriptions } from "../application/editor/transcriptions.ts"
import { VideoTools } from "../application/editor/video-tools.ts"
import { VideoToolsRow } from "../application/editor/video-tools-row.ts"
import { WorkbenchUpdate } from "../application/editor/workbench-update.ts"
import type { Updates } from "../application/updates.ts"
import { CachedCopies } from "../infrastructure/editor/cached-copies.ts"
import { FoundersFolders } from "../infrastructure/editor/computer-folders.ts"
import { DrawingPages } from "../infrastructure/editor/drawing-pages.ts"
import { EngineProcess } from "../infrastructure/editor/engine-process.ts"
import { ExportFiles } from "../infrastructure/editor/export-store.ts"
import { FileListStore } from "../infrastructure/editor/file-list-store.ts"
import { chooseFolder, chooseVideo } from "../infrastructure/editor/file-window.ts"
import { HabitsFile } from "../infrastructure/editor/habits-file.ts"
import { HeardWordsStore } from "../infrastructure/editor/heard-words-store.ts"
import { bringSample } from "../infrastructure/editor/kept-sample.ts"
import { localDisk } from "../infrastructure/editor/local-disk.ts"
import { MediaAddress } from "../infrastructure/editor/media-address.ts"
import { ProductProjects } from "../infrastructure/editor/member-projects.ts"
import { ProjectPictures } from "../infrastructure/editor/project-pictures.ts"
import { RecordingCache } from "../infrastructure/editor/recording-cache.ts"
import { readOffered, SignedVideoToolsFolder } from "../infrastructure/editor/signed-video-tools.ts"
import { ownSession } from "../infrastructure/own-session.ts"
import { safeCause } from "../infrastructure/safe-cause.ts"
import { SignedDownload } from "../infrastructure/signed-download.ts"
import type { SignedInSite } from "../infrastructure/views/realm-memberships.ts"
import type { SiteLink } from "../infrastructure/views/realm-view.ts"
import { EditorLinkDesk, type AbilityAnswers } from "../presentation/editor-link.ts"

/** What the video editor keeps, in the app data folder. The packages' removal hooks name both. */
const VIDEO_FOLDER = "video"
const TOOLS_FOLDER = "tools"
/** The download goes to its own release host with nothing of any sign-in. */
const TOOLS_PARTITION = "video-tools"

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
  readonly tools: VideoAgentTools
  readonly projectPage: (projectId: string) => string
}

export interface Editor {
  /** The link that the pages of each product get. Only the product that edits videos has one. */
  readonly links: ReadonlyMap<string, SiteLink>
  /** Missing in a copy without the signed list of the video tools. */
  readonly tools: VideoTools | undefined
  readonly toolsRow: VideoToolsRow | undefined
  readonly exports: Exports
  /** Missing in a copy without the signed list of the video tools. */
  readonly agents: AgentVideos | undefined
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
  const isMember = () => admits(product.id)
  const folder = join(data, VIDEO_FOLDER)
  const habits = new HabitsFile(folder)
  const tell = (event: LinkEvent) => {
    desk.tell(event)
    if (event.kind === "exports") agentTools.exportsChanged()
  }
  const engine: EngineProcess = new EngineProcess({
    entry: join(import.meta.dirname, "..", "engine", "engine.js"),
    tools: async () => toolsFolder?.installedFolder(),
  })
  const cache = new RecordingCache(folder, engine)
  void cache.trim().catch((error: unknown) => console.error(`making room in the video editor's cache failed: ${safeCause(error)}`))
  const copies = new Copies({ engine, folders: new CachedCopies(cache), tell, isWriting: () => transcriptions.isWriting, failed: error => console.error(`copying a recording failed: ${safeCause(error)}`) })
  const words = new HeardWordsStore(fingerprint => cache.folderOf(fingerprint))
  const transcriptions: Transcriptions = new Transcriptions({
    engine, tell, words,
    sounds: cache,
    rested: () => copies.goOn(),
    failed: error => console.error(`writing words down failed: ${safeCause(error)}`),
  })
  const release = async () => {
    await Promise.all([copies.stop(), transcriptions.stopAll()])
    await engine.stop()
  }
  const files = new LocalFiles({ list: new FileListStore(folder), disk: localDisk, engine, newId: randomUUID, changed: () => tell({ kind: "files" }) })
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
  const pages = new DrawingPages()
  const folders: ExportFolders = new ExportFolders({ computer, habits, newId: randomUUID, promised: path => exports.underWay(path) })
  const exports: Exports = await Exports.open({
    engine, habits, tell,
    store: new ExportFiles(folder),
    files: computer,
    recordings: files,
    folderAt: id => folders.at(id),
    changed: isRunning => {
      pages.draw(isRunning)
      if (!isRunning) copies.leave("Full")
    },
    failed: error => console.error(`an export failed: ${safeCause(error)}`),
  })
  const agentTools = new VideoAgentTools({
    files, transcriptions, exports, tell,
    projects: new ProductProjects(site),
    plans: videos.plans,
    newId: randomUUID,
    failed: error => console.error(`an agent's work on a video failed: ${safeCause(error)}`),
  })
  const { tools, row, toolsFolder } = await openTools({ folder, habits, isMember, isNeeded: () => exports.isRunning, publish, tell, release })
  const media = new MediaAddress({ origin: product.origin, admits: isMember, files, cache, copies, exports, pictures: new ProjectPictures(folder) })
  const update = updates && new WorkbenchUpdate({ updates, restart: () => publish({ type: "restartWanted" }) })
  const desk = new EditorLinkDesk({
    origin: product.origin,
    admits: isMember,
    workbench: app.getVersion(),
    place: () => habits.place(),
    media: {
      open: view => {
        // A page that came anew draws what the one before it left. It hears of it after its answer.
        setImmediate(() => {
          exports.pageCame()
          agentTools.pageCame()
        })
        return media.open(view)
      },
      close: view => {
        media.close(view)
        // The project that was watched is gone with its page.
        copies.leave("Play")
      },
    },
    tools: () => tools?.state,
    abilities: {
      // Without the tools' programs nothing here can open a recording.
      ...tools && row && { tools: answerTools(tools, row), recordings: answerRecordings(files, copies, sample, title => chooseVideo(window, title)), words: answerWords(files, transcriptions), exports: answerExports(exports, folders, agentTools, (...handed) => desk.hand(...handed)) },
      ...update && { update: { "workbench.update": async () => ({ ok: true, value: { isUpdating: await update.begin() } }) } },
    },
    ...tools && { takeDropped: dropped => addDropped(files, dropped) },
    failed: error => console.error(`answering a page of the video editor failed: ${safeCause(error)}`),
  })
  const link: SiteLink = {
    preload: join(import.meta.dirname, "..", "editor-preload", "editor.cjs"),
    switches: [`${EDITOR_ORIGIN_SWITCH}=${product.origin}`],
    attach: contents => {
      // Not before: the browser storage of a product that this member never opens isn't even touched.
      media.serve(contents.session)
      pages.attach(contents)
      desk.attach(contents)
    },
  }
  return {
    links: new Map([[product.id, link]]),
    tools,
    toolsRow: row,
    exports,
    agents: tools && { tools: agentTools, projectPage: videos.projectPage },
    memberChanged: () => {
      desk.memberChanged()
      row?.changed()
    },
    updateChanged: () => update?.changed(),
    dispose: async () => {
      media.stop()
      await Promise.all([tools?.dispose(), exports.dispose()])
      await release()
    },
  }
}

function answerTools(tools: VideoTools, row: VideoToolsRow): AbilityAnswers<"tools"> {
  return {
    "tools.install": () => {
      row.pageAsked()
      return Promise.resolve({ ok: true, value: tools.install() })
    },
    "tools.stop": async () => ({ ok: true, value: await tools.stop() }),
  }
}

function answerRecordings(files: LocalFiles, copies: Copies, sample: Sample, choose: (title: string) => Promise<string | undefined>): AbilityAnswers<"recordings"> {
  return {
    "recordings.pick": async () => {
      const path = await choose("Add a recording")
      return path === undefined ? { ok: true, value: { files: [] } } : inList(await files.add(path, "Recording"))
    },
    "recordings.sample": () => sample.open(),
    "recordings.here": async ({ fingerprints }) => ({ ok: true, value: await files.here(fingerprints) }),
    "recordings.find": async ({ fingerprint }) => {
      const path = await choose("Find the recording")
      return path === undefined ? { ok: false, problem: { code: "Closed" } } : files.pointTo(fingerprint, path, "Recording")
    },
    "copies.prepare": async ({ id, kind, atMs }) => {
      const file = await files.open(id)
      if (!file) return { ok: false, problem: { code: "NotHere" } }
      await copies.prepare(file, kind, atMs)
      return { ok: true, value: { partMs: COPY_PART_MS } }
    },
    "copies.stop": ({ id, kind }) => {
      copies.leave(kind, id)
      return Promise.resolve({ ok: true, value: null })
    },
  }
}

function answerWords(files: LocalFiles, transcriptions: Transcriptions): AbilityAnswers<"words"> {
  const about = async (id: string, answer: (file: LocalFile) => Promise<Transcription>): Promise<Answer<Transcription>> => {
    const file = await files.open(id)
    return file ? { ok: true, value: await answer(file) } : { ok: false, problem: { code: "NotHere" } }
  }
  return {
    "words.write": ({ id, track, language }) => about(id, file => transcriptions.write(file, track, language)),
    "words.stop": ({ id, track, language }) => about(id, file => transcriptions.stop(file, track, language)),
    "words.read": async ({ key, afterPart }) => ({ ok: true, value: await transcriptions.read(key, afterPart) }),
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

function answerExports(exports: Exports, folders: ExportFolders, agents: VideoAgentTools, hand: (...handed: Parameters<EditorLinkDesk["hand"]>) => void): AbilityAnswers<"exports"> {
  const known = async (video: VideoExport | Promise<VideoExport>): Promise<Answer<VideoExport>> => ({ ok: true, value: await video })
  // The page may still work on a stretch of an export that was cancelled.
  const wanted = (isWanted: boolean): Answer<null> => isWanted ? { ok: true, value: null } : { ok: false, problem: { code: "NotHere" } }
  return {
    "folder.usual": async () => ({ ok: true, value: await folders.usual() }),
    "folder.choose": () => folders.choose(),
    "exports.start": async order => {
      const answer = await exports.start(order, agents.whoAsked(order.id))
      agents.ordered(order.id, answer)
      return answer
    },
    "exports.cancel": ({ id }) => known(exports.cancel(id)),
    "exports.show": ({ id }) => known(exports.show(id)),
    "exports.play": ({ id }) => exports.play(id),
    "exports.seen": ({ id }) => known(exports.seen(id)),
    "exports.reported": ({ id }) => known(exports.reported(id)),
    "exports.list": () => Promise.resolve({ ok: true, value: exports.list() }),
    "stretches.port": async ({ exportId, index }, asker) => {
      const port = await exports.port(exportId, index)
      // The engine's own port, which the application only passes on.
      if (port) hand(asker, { exportId, index }, port as MessagePortMain)
      return wanted(port !== undefined)
    },
    "stretches.done": async ({ exportId, index }) => wanted(await exports.drawn(exportId, index, true)),
    "stretches.failed": async ({ exportId, index }) => wanted(await exports.drawn(exportId, index, false)),
  }
}

/** Adds them one after the other, up to the first that can't be used. */
async function addDropped(files: LocalFiles, dropped: readonly DroppedFile[]): Promise<Answer<{ files: LocalRecording[] }>> {
  const added: LocalRecording[] = []
  for (const { name, path } of dropped) {
    const answer: Answer<LocalRecording> = path === "" ? { ok: false, problem: { code: "CantBeRead", fileName: name } } : await files.add(path, "Recording")
    if (!answer.ok) return answer
    added.push(answer.value)
  }
  return { ok: true, value: { files: added } }
}

function inList(answer: Answer<LocalRecording>): Answer<{ files: LocalRecording[] }> {
  return answer.ok ? { ok: true, value: { files: [answer.value] } } : answer
}

interface ToolsParts {
  readonly folder: string
  readonly habits: HabitsFile
  readonly isMember: () => boolean
  readonly isNeeded: () => boolean
  readonly publish: (event: HostEvent) => void
  readonly tell: (event: LinkEvent) => void
  /** Ends what runs in the folder of the tools. */
  readonly release: () => Promise<void>
}

async function openTools({ folder, habits, isMember, isNeeded, publish, tell, release }: ToolsParts): Promise<{ readonly tools?: VideoTools, readonly row?: VideoToolsRow, readonly toolsFolder?: SignedVideoToolsFolder }> {
  // Packaging puts the list into the program, where its integrity check covers it.
  const offered = await readOffered(import.meta.dirname)
  if (!offered) return {}
  const download = new SignedDownload({
    layout: currentLayout(currentChannel),
    // Its browser storage is made with the first download, and never for a member who edits no videos.
    fetch: (url, { signal }) => ownSession(TOOLS_PARTITION).fetch(url, { signal, credentials: "omit", cache: "no-store" }),
  })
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
  const row = await VideoToolsRow.open({
    tools, publish,
    asked: habits,
    admits: isMember,
    failed: error => console.error(`the habits of the video editor failed: ${safeCause(error)}`),
  })
  return { tools, row, toolsFolder }
}
