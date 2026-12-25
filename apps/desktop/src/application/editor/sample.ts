import type { Answer, HeardPart, LinkValue } from "@workbench/contracts"

import type { RecordingFile } from "./file-kinds.ts"
import type { LocalFiles } from "./local-files.ts"
import type { HeardWords } from "./transcriptions.ts"

/** The recording to practise on, as the video tools brought it. */
export interface BroughtSample {
  /** A copy that stays when the tools are updated or removed. */
  readonly path: string
  /** What is said in its first sound, in the language that is heard. */
  readonly heard: readonly HeardPart[]
  /** The file with the loudness of that sound. */
  readonly levels: string
}

interface SampleDependencies {
  /** Nothing while no video tools are installed. */
  readonly bring: () => Promise<BroughtSample | undefined>
  readonly files: Pick<LocalFiles, "add" | "openRecording">
  readonly words: Pick<HeardWords, "write">
  /** Keeps the loudness of a sound that was measured before. */
  readonly keepLevels: (recording: RecordingFile, track: number, levels: string) => Promise<void>
}

/** Opens the sample like any recording of the founder, only that nobody has to listen to it first. */
export class Sample {
  readonly #deps: SampleDependencies

  constructor(deps: SampleDependencies) {
    this.#deps = deps
  }

  async open(): Promise<Answer<LinkValue<"recordings.sample">>> {
    const { bring, files, words, keepLevels } = this.#deps
    const brought = await bring()
    if (!brought) return { ok: false, problem: { code: "Unsupported" } }
    const added = await files.add(brought.path, ["Recording"])
    if (!added.ok) return added
    const recording = await files.openRecording(added.value.id)
    const [first] = added.value.soundTracks
    if (!recording || !first) throw new Error("The sample is gone, or has no sound")
    await words.write({ fingerprint: added.value.fingerprint, track: first.index, language: "auto" }, brought.heard)
    await keepLevels(recording, first.index, brought.levels)
    return { ok: true, value: { file: added.value, heard: [...brought.heard] } }
  }
}
