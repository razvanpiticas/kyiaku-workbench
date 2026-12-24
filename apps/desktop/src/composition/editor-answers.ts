import { COPY_PART_MS, type Answer, type DroppedFile, type LocalRecording, type Transcription, type VideoExport } from "@workbench/contracts"
import type { MessagePortMain } from "electron"

import type { VideoAgentTools } from "../application/editor/agent-tools.ts"
import type { Copies } from "../application/editor/copies.ts"
import type { ExportFolders } from "../application/editor/export-folders.ts"
import type { Exports } from "../application/editor/exports.ts"
import type { LocalFile, LocalFiles } from "../application/editor/local-files.ts"
import type { Sample } from "../application/editor/sample.ts"
import type { Transcriptions } from "../application/editor/transcriptions.ts"
import type { VideoTools } from "../application/editor/video-tools.ts"
import type { VideoToolsRow } from "../application/editor/video-tools-row.ts"
import type { AbilityAnswers, EditorLinkDesk } from "../presentation/editor-link.ts"

export function answerTools(tools: VideoTools, row: VideoToolsRow): AbilityAnswers<"tools"> {
  return {
    "tools.install": () => {
      row.pageAsked()
      return Promise.resolve({ ok: true, value: tools.install() })
    },
    "tools.stop": async () => ({ ok: true, value: await tools.stop() }),
  }
}

export function answerRecordings(files: LocalFiles, copies: Copies, sample: Sample, choose: (title: string) => Promise<string | undefined>): AbilityAnswers<"recordings"> {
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

export function answerWords(files: LocalFiles, transcriptions: Transcriptions): AbilityAnswers<"words"> {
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

export function answerExports(exports: Exports, folders: ExportFolders, agents: VideoAgentTools, hand: (...handed: Parameters<EditorLinkDesk["hand"]>) => void): AbilityAnswers<"exports"> {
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
export async function addDropped(files: LocalFiles, dropped: readonly DroppedFile[]): Promise<Answer<{ files: LocalRecording[] }>> {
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
