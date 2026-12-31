import type { ExportOrder } from "@workbench/contracts"

import type { HeardFile } from "./file-kinds.ts"
import type { LocalFiles } from "./local-files.ts"
import type { MadeSounds } from "./made-sounds.ts"
import type { SoundPlace, VideoEngine } from "./video-engine.ts"
import type { Asked as AskedVoice, VoiceCleaning } from "./voice-cleaning.ts"

export interface ExportSoundParts {
  readonly madeSounds?: Pick<MadeSounds, "whenDone">
  readonly recordings: Pick<LocalFiles, "open">
  readonly voices: Pick<VoiceCleaning, "nameOf" | "whenDone">
  readonly engine: Pick<VideoEngine, "lufs" | "effectMemoryMs">
}

type OrderedSound = ExportOrder["sound"][number]
type Lines = NonNullable<OrderedSound["lines"]>

/** One sound of the film, by the file it is in now. */
export interface ExportSound extends SoundPlace, Pick<OrderedSound, "startMs" | "endMs" | "atMs" | "clockPpm" | "lines" | "effects" | "group" | "isOnlyWhereVoiceIs"> {
  /** What is heard in the file, wherever that lies: a part of the film's sound is known by it. */
  readonly name: string
}

/** A cleaned voice is alone in its file. */
const CLEANED = { kind: "Recording", track: 0 } as const

/** What is heard in a film, by the files as they are now. Waits for the voices that are still being cleaned. */
export async function soundOf(sounds: readonly OrderedSound[], parts: ExportSoundParts, signal: AbortSignal): Promise<ExportSound[]> {
  const files = new Map<string, HeardFile>()
  const loudness = new Map<string, number | null>()
  const heard: ExportSound[] = []
  for (const { recording, track, startMs, endMs, atMs, cleaned, recordedLufs, clockPpm, lines, effects, group, isOnlyWhereVoiceIs, made } of sounds) {
    const file = files.get(recording) ?? await heardFile(recording, parts)
    files.set(recording, file)
    const nameOf = (sound: string) => `${file.facts.fingerprint} ${sound}`
    const placed = { startMs, endMs, atMs, clockPpm, effects, group, isOnlyWhereVoiceIs }
    if (made) {
      if (!parts.madeSounds) throw new Error("This Workbench cannot make a sound at another speed.")
      const path = await parts.madeSounds.whenDone(made, file, track, signal)
      heard.push({ ...placed, lines, kind: "Sound", name: nameOf("made " + made), path, track: 0 })
      continue
    }
    if (cleaned === undefined) {
      heard.push({ name: nameOf(String(track)), path: file.path, kind: file.kind, track, ...placed, lines })
      continue
    }
    if (file.kind !== "Recording") throw new Error("Only the voice in a recording can be clean")
    const voice = { ...CLEANED, path: await parts.voices.whenDone(file, track, cleaned, signal) }
    if (recordedLufs !== undefined && !loudness.has(voice.path)) loudness.set(voice.path, await parts.engine.lufs(voice, signal))
    heard.push({ name: nameOf(`voice ${parts.voices.nameOf(track, cleaned)}`), ...voice, ...placed, lines: recordedLufs === undefined ? lines : setRight(lines ?? [], recordedLufs, loudness.get(voice.path) ?? recordedLufs, atMs) })
  }
  return heard
}

/** The voices that a film wants clean, each once. */
export async function cleanedVoicesOf(sounds: readonly OrderedSound[], recordings: Pick<LocalFiles, "open">): Promise<AskedVoice[]> {
  const voices = new Map<string, AskedVoice>()
  for (const { recording, track, cleaned } of sounds) {
    const name = `${recording}:${track}:${cleaned}`
    if (cleaned === undefined || voices.has(name)) continue
    const file = await recordings.open(recording)
    if (file?.kind === "Recording") voices.set(name, [file, track, cleaned])
  }
  return [...voices.values()]
}

/** Brings a voice to where its lines wanted it, which were reckoned before anybody knew how loud it is once it is clean. */
function setRight(lines: Lines, recordedLufs: number, lufs: number, atMs: number): Lines {
  return [...lines, [[atMs, 10 ** ((recordedLufs - lufs) / 20)]]]
}

async function heardFile(id: string, { recordings }: ExportSoundParts): Promise<HeardFile> {
  const file = await recordings.open(id)
  if (!file) throw new Error("A file of the film was moved while it was exported")
  if (file.kind !== "Recording" && file.kind !== "Sound") throw new Error("The file ordered as a sound has no sound")
  return file
}
