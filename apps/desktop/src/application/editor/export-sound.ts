import type { ExportOrder } from "@workbench/contracts"

import type { HeardFile } from "./file-kinds.ts"
import type { LocalFiles } from "./local-files.ts"
import type { FinishJob, VideoEngine } from "./video-engine.ts"
import type { VoiceCleaning } from "./voice-cleaning.ts"

interface ExportSoundParts {
  readonly recordings: Pick<LocalFiles, "open">
  readonly voices: Pick<VoiceCleaning, "whenDone">
  readonly engine: Pick<VideoEngine, "lufs">
}

type OrderedSound = ExportOrder["sound"][number]
type HeardSounds = FinishJob["sound"]
type Lines = NonNullable<OrderedSound["lines"]>
/** A cleaned voice is alone in its file. */
const CLEANED = { kind: "Recording", track: 0 } as const

/** What is heard in a film, by the files as they are now. Waits for the voices that are still being cleaned. */
export async function soundOf(sounds: readonly OrderedSound[], parts: ExportSoundParts, signal: AbortSignal): Promise<HeardSounds> {
  const files = new Map<string, HeardFile>()
  const loudness = new Map<string, number | null>()
  const heard: HeardSounds = []
  for (const { recording, track, startMs, endMs, atMs, cleaned, recordedLufs, clockPpm, lines } of sounds) {
    const file = files.get(recording) ?? await heardFile(recording, parts)
    files.set(recording, file)
    const placed = { startMs, endMs, atMs, clockPpm }
    if (cleaned === undefined) {
      heard.push({ path: file.path, kind: file.kind, track, ...placed, lines })
      continue
    }
    if (file.kind !== "Recording") throw new Error("Only the voice in a recording can be clean")
    const voice = { ...CLEANED, path: await parts.voices.whenDone(file, track, cleaned, signal) }
    if (recordedLufs !== undefined && !loudness.has(voice.path)) loudness.set(voice.path, await parts.engine.lufs(voice, signal))
    heard.push({ ...voice, ...placed, lines: recordedLufs === undefined ? lines : setRight(lines ?? [], recordedLufs, loudness.get(voice.path) ?? recordedLufs, atMs) })
  }
  return heard
}

/** Brings a voice to where its lines wanted it, which were reckoned before anybody knew how loud it is once it is clean. */
function setRight(lines: Lines, recordedLufs: number, lufs: number, atMs: number): Lines {
  return [...lines, [[atMs, 10 ** ((recordedLufs - lufs) / 20)]]]
}

async function heardFile(id: string, { recordings }: ExportSoundParts): Promise<HeardFile> {
  const file = await recordings.open(id)
  if (!file) throw new Error("A file of the film was moved while it was exported")
  if (file.kind === "Picture") throw new Error("A picture was ordered as a sound")
  return file
}
