import { COPY_PART_MS, PROGRAM_PORT, STRETCH_PORT, type Answer, type DroppedFile, type FileUse, type LocalFile, type LocalRecording, type Transcription, type VideoExport, type VoiceState } from "@workbench/contracts"
import type { MessagePortMain } from "electron"

import type { AgentLooks } from "../application/editor/agent-looks.ts"
import type { AgentSight } from "../application/editor/agent-sight.ts"
import type { AgentTabs } from "../application/editor/agent-tabs.ts"
import type { VideoAgentTools } from "../application/editor/agent-tools.ts"
import type { Copies } from "../application/editor/copies.ts"
import type { EditorComments } from "../application/editor/editor-comments.ts"
import type { ExportFolders } from "../application/editor/export-folders.ts"
import type { Exports } from "../application/editor/exports.ts"
import type { SavedPictures } from "../infrastructure/editor/saved-pictures.ts"
import { KINDS_FOR, type HeardFile, type RecordingFile } from "../application/editor/file-kinds.ts"
import type { KeptParts } from "../application/editor/kept-parts.ts"
import type { LineUps } from "../application/editor/line-ups.ts"
import type { LocalFiles } from "../application/editor/local-files.ts"
import type { MakingAhead } from "../application/editor/making-ahead.ts"
import type { ProgramPages } from "../application/editor/program-pages.ts"
import type { Sample } from "../application/editor/sample.ts"
import type { SceneFolder } from "../application/editor/scene-folder.ts"
import type { PersonCutting } from "../application/editor/person-cutting.ts"
import type { SceneWindows } from "../application/editor/scene-windows.ts"
import type { Transcriptions } from "../application/editor/transcriptions.ts"
import type { VideoTools } from "../application/editor/video-tools.ts"
import type { VideoToolsRow } from "../application/editor/video-tools-row.ts"
import type { VoiceCleaning } from "../application/editor/voice-cleaning.ts"
import type { AbilityAnswers, EditorLinkDesk } from "../presentation/editor-link.ts"

const RECORDING = ["Recording"] as const
/** What the computer's window says, for each thing a file is chosen for. */
const PICK_TITLES: Readonly<Record<FileUse, string>> = { Camera: "Choose the camera's file", PictureOrClip: "Choose a picture or a clip", Music: "Choose a song", ShortSound: "Choose a sound", Voice: "Choose a voice", SceneFile: "Choose a file for the scene" }

/** Opens the computer's window for a file of one use. Nothing when it was closed. */
type ChooseFile = (title: string, use: FileUse) => Promise<string | undefined>

export function answerTools(tools: VideoTools, row: VideoToolsRow): AbilityAnswers<"tools"> {
  return {
    "tools.install": () => {
      row.pageAsked()
      return Promise.resolve({ ok: true, value: tools.install() })
    },
    "tools.stop": async () => ({ ok: true, value: await tools.stop() }),
  }
}

export function answerRecordings(files: LocalFiles, copies: Copies, sample: Sample, choose: ChooseFile): AbilityAnswers<"recordings"> {
  return {
    "recordings.pick": async () => {
      const path = await choose("Add a recording", "Camera")
      return path === undefined ? { ok: true, value: { files: [] } } : inList(await files.add(path, RECORDING))
    },
    "recordings.sample": () => sample.open(),
    "recordings.here": async ({ fingerprints }) => ({ ok: true, value: await files.here(fingerprints) }),
    "recordings.find": async ({ fingerprint }) => {
      const path = await choose("Find the recording", "Camera")
      return path === undefined ? { ok: false, problem: { code: "Closed" } } : files.pointTo(fingerprint, path, RECORDING)
    },
    "copies.prepare": async ({ id, kind, atMs }) => {
      const file = await files.openRecording(id)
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

export function answerFiles(files: LocalFiles, choose: ChooseFile): AbilityAnswers<"files"> {
  return {
    "files.pick": async ({ for: use }) => {
      const path = await choose(PICK_TITLES[use], use)
      return path === undefined ? { ok: true, value: { files: [] } } : inList(await files.add(path, KINDS_FOR[use]))
    },
    "files.find": async ({ fingerprint, for: use }) => {
      const path = await choose("Find the file", use)
      return path === undefined ? { ok: false, problem: { code: "Closed" } } : files.pointTo(fingerprint, path, KINDS_FOR[use])
    },
    "files.used": async ({ id, for: use }) => {
      await files.used(id, use)
      return { ok: true, value: null }
    },
    "files.usedBefore": async ({ for: uses, atMost }) => ({ ok: true, value: { files: await files.usedBefore(uses, atMost) } }),
  }
}

export function answerCamera(lineUps: LineUps): AbilityAnswers<"camera"> {
  return {
    "camera.lineUp": asked => lineUps.lineUp(asked),
    "camera.stop": ({ camera }) => {
      lineUps.stop(camera)
      return Promise.resolve({ ok: true, value: null })
    },
  }
}

/** Answers about one recording, when it is where it was. */
async function about<State extends Transcription | VoiceState>(files: LocalFiles, id: string, answer: (file: RecordingFile) => Promise<State>): Promise<Answer<State>> {
  const file = await files.openRecording(id)
  return file ? { ok: true, value: await answer(file) } : { ok: false, problem: { code: "NotHere" } }
}

export function answerVoice(files: LocalFiles, voices: VoiceCleaning): AbilityAnswers<"voice"> {
  return {
    "voice.clean": ({ id, track, strength }) => about(files, id, file => voices.clean(file, track, strength)),
    "voice.stop": ({ id, track, strength }) => about(files, id, file => voices.stop(file, track, strength)),
  }
}

export function answerMoments(looks: AgentLooks): AbilityAnswers<"moments"> {
  // An agent may have given up meanwhile.
  const waited = (isWaited: boolean): Promise<Answer<null>> => Promise.resolve(isWaited ? { ok: true, value: null } : { ok: false, problem: { code: "NotHere" } })
  return {
    "look.done": drawn => waited(looks.done(drawn)),
    "look.failed": failed => waited(looks.failed(failed)),
  }
}

/** The founder's request to an agent in a tab of the console, and the comments that they write for one. */
export function answerAgents(tabs: AgentTabs, comments: EditorComments): AbilityAnswers<"agents"> {
  return {
    "agents.list": about => Promise.resolve({ ok: true, value: tabs.list(about) }),
    "agents.choose": ({ tabId, ...about }) => {
      tabs.choose(about, tabId)
      return Promise.resolve({ ok: true, value: null })
    },
    "agents.send": async ({ tabId, words }) => ({ ok: true, value: { outcome: await tabs.send(tabId, words) } }),
    "agents.start": async ({ agent, ...about }) => ({ ok: true, value: await tabs.start(about, agent) }),
    "agents.stop": ({ runId }) => {
      tabs.stop(runId)
      return Promise.resolve({ ok: true, value: null })
    },
    "comments.written": comment => {
      comments.written(comment)
      return Promise.resolve({ ok: true, value: null })
    },
  }
}

export function answerWords(files: LocalFiles, transcriptions: Transcriptions): AbilityAnswers<"words"> {
  const heard = async (id: string, action: (file: HeardFile) => Promise<Transcription>): Promise<Answer<Transcription>> => {
    const file = await files.open(id)
    if (file?.kind !== "Sound" && file?.kind !== "Recording") return { ok: false, problem: { code: "NotHere" } }
    return { ok: true, value: await action(file) }
  }
  return {
    "words.write": ({ id, track, language }) => heard(id, file => transcriptions.write(file, track, language)),
    "words.stop": ({ id, track, language }) => heard(id, file => transcriptions.stop(file, track, language)),
    "words.read": async ({ key, afterPart }) => ({ ok: true, value: await transcriptions.read(key, afterPart) }),
  }
}

/** What a page draws goes to whoever asked it for that: an export, or what is made ahead. */
export type AskedStretches = Pick<Exports, "take" | "port" | "drawn">

export function askedStretches(exports: Exports, ahead: MakingAhead): AskedStretches {
  return {
    take: async (...given) => await exports.take(...given) || ahead.take(...given),
    port: async (...asked) => await exports.port(...asked) ?? ahead.port(...asked),
    drawn: async (...told) => await exports.drawn(...told) || ahead.drawn(...told),
  }
}

/** Hands a port to the page that asked for it. */
type Hand = (...handed: Parameters<EditorLinkDesk["hand"]>) => void

export function answerExports(exports: Exports, stretches: AskedStretches, folders: ExportFolders, agents: VideoAgentTools, hand: Hand, stills: SavedPictures): AbilityAnswers<"exports"> {
  const known = async (video: VideoExport | Promise<VideoExport>): Promise<Answer<VideoExport>> => ({ ok: true, value: await video })
  // The page may still work on a stretch of an export that was cancelled.
  const wanted = (isWanted: boolean): Answer<null> => isWanted ? { ok: true, value: null } : { ok: false, problem: { code: "NotHere" } }
  return {
    "folder.usual": async () => ({ ok: true, value: await folders.usual() }),
    "folder.choose": () => folders.choose(),
    "pictures.save": (asked, { view }) => stills.save(view, asked),
    "exports.limits": async input => ({ ok: true, value: { fits: await exports.fits(input) } }),
    "exports.start": async order => {
      const answer = await exports.start(order, agents.whoAsked(order.id))
      if (!order.moreToCome || !answer.ok) agents.ordered(order.id, answer)
      return answer
    },
    "exports.add": async part => {
      const answer = await exports.add(part)
      if (!part.moreToCome || !answer.ok) agents.ordered(part.id, answer)
      return answer.ok ? { ok: true, value: null } : answer
    },
    "exports.rowFailed": row => {
      exports.rowFailed(row)
      return Promise.resolve(wanted(true))
    },
    "exports.stop": ({ id }) => known(exports.stop(id)),
    "exports.goOn": ({ id }) => known(exports.goOn(id)),
    "exports.drop": ({ id }) => known(exports.drop(id)),
    "exports.cancel": ({ id }) => known(exports.cancel(id)),
    "exports.show": ({ id }) => known(exports.show(id)),
    "exports.play": ({ id }) => exports.play(id),
    "exports.seen": ({ id }) => known(exports.seen(id)),
    "exports.reported": ({ id }) => known(exports.reported(id)),
    "exports.list": () => Promise.resolve({ ok: true, value: exports.list() }),
    "stretches.port": async ({ exportId, index }, asker) => {
      const port = await stretches.port(exportId, index)
      // The engine's own port, which the application only passes on.
      if (port) hand(asker, { kind: STRETCH_PORT, exportId, index }, port as MessagePortMain)
      return wanted(port !== undefined)
    },
    "stretches.done": async ({ exportId, index, isMakeshift }) => wanted(await stretches.drawn(exportId, index, true, isMakeshift)),
    "stretches.failed": async ({ exportId, index }) => wanted(await stretches.drawn(exportId, index, false)),
  }
}

/** The hidden windows in which the programs of a look run. */
export function answerPrograms(programs: ProgramPages, hand: Hand): AbilityAnswers<"programs"> {
  return {
    "programs.open": async ({ id, document }, asker) => {
      const port = await programs.open(id, document, asker.view)
      if (port === undefined) return { ok: false, problem: { code: "NoRoom" } }
      // The window's own port, which the application only passes on.
      hand(asker, { kind: PROGRAM_PORT, id }, port as MessagePortMain)
      return { ok: true, value: null }
    },
    "programs.close": ({ id }, { view }) => {
      programs.close(id, view)
      return Promise.resolve({ ok: true, value: null })
    },
  }
}

/** A scene receives the same private port as a piece, along with addresses for the files of its own project. */
export function answerScenes(scenes: SceneWindows, hand: Hand, sight: AgentSight, people: PersonCutting): AbilityAnswers<"scenes"> {
  const accepted = (ok: boolean): Promise<Answer<null>> => Promise.resolve(ok ? { ok: true, value: null } : { ok: false, problem: { code: "NotHere" } })
  return {
    "person.standing": () => Promise.resolve(people.standing()),
    "person.install": ({ photographs }) => Promise.resolve(people.install(photographs)),
    "person.cutOut": input => people.begin(input),
    "person.stop": ({ id }) => people.stop(id),
    "sight.done": drawn => accepted(sight.done(drawn)),
    "sight.failed": failed => accepted(sight.failed(failed)),
    "page.knows": ({ abilities }, { view }) => {
      scenes.knows(view, abilities)
      if (scenes.knowsScenes(view)) people.pageCame()
      return Promise.resolve({ ok: true, value: null })
    },
    "scenes.open": async (input, asker) => {
      const opened = await scenes.open(input, asker.view)
      if (!opened) return { ok: false, problem: { code: "NoRoom" } }
      try {
        hand(asker, { kind: PROGRAM_PORT, id: input.id }, opened.port as MessagePortMain)
      } catch (error) {
        scenes.close(input.id, asker.view)
        throw error
      }
      return { ok: true, value: { missing: opened.missing } }
    },
    "scenes.where": async ({ id }, { view }) => ({ ok: true, value: await scenes.where(id, view) }),
    "scenes.asked": ({ id }, { view }) => Promise.resolve({ ok: true, value: scenes.asked(id, view) }),
    "scenes.seen": ({ id, seen }, { view }) => {
      scenes.seen(id, seen, view)
      return Promise.resolve({ ok: true, value: null })
    },
    "scenes.close": ({ id }, { view }) => {
      scenes.close(id, view)
      return Promise.resolve({ ok: true, value: null })
    },
  }
}

/** What this Workbench keeps by keys, and what it makes of that before anybody asks for a file. */
export function answerParts(kept: KeptParts, exports: Exports, ahead: MakingAhead, folder: SceneFolder, people: PersonCutting): AbilityAnswers<"parts"> {
  return {
    "ahead.begin": (offer, { view }) => {
      ahead.begin(offer, view)
      return Promise.resolve({ ok: true, value: null })
    },
    "ahead.stop": ({ id, keepsPlaying }) => {
      ahead.stop(id, keepsPlaying)
      return Promise.resolve({ ok: true, value: null })
    },
    "exports.estimate": asked => exports.estimate(asked),
    "projects.copied": async ({ projectId, copyId }) => {
      await Promise.all([kept.copied(projectId, copyId), folder.copied(projectId, copyId)])
      return { ok: true, value: null }
    },
    "projects.deleted": async ({ projectId }) => {
      await people.stopAll(projectId)
      exports.leave(projectId)
      await Promise.all([kept.deleted(projectId), folder.deleted(projectId)])
      return { ok: true, value: null }
    },
  }
}

/** Adds them one after the other, up to the first that can't be used. */
export async function addDropped(files: LocalFiles, dropped: readonly DroppedFile[]): Promise<Answer<{ files: LocalRecording[] }>> {
  const added: LocalRecording[] = []
  for (const { name, path } of dropped) {
    const answer: Answer<LocalRecording> = path === "" ? { ok: false, problem: { code: "CantBeRead", fileName: name } } : await files.add(path, RECORDING)
    if (!answer.ok) return answer
    added.push(answer.value)
  }
  return { ok: true, value: { files: added } }
}

/** The same for files of every kind. One without a place on the disk isn't here: the page may still hand over a picture itself. */
export async function addDroppedFor(files: LocalFiles, dropped: readonly DroppedFile[], use: FileUse | "Anything"): Promise<Answer<{ files: LocalFile[] }>> {
  const added: LocalFile[] = []
  for (const { name, path } of dropped) {
    const answer: Answer<LocalFile> = path === "" ? { ok: false, problem: { code: "NotHere", fileName: name } } : await files.add(path, KINDS_FOR[use])
    if (!answer.ok) return answer
    added.push(answer.value)
  }
  return { ok: true, value: { files: added } }
}

function inList<File>(answer: Answer<File>): Answer<{ files: File[] }> {
  return answer.ok ? { ok: true, value: { files: [answer.value] } } : answer
}
