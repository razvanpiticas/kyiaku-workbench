import type { ExportOrder } from "@workbench/contracts"

import type { RecordingFile } from "./file-kinds.ts"
import type { KeptParts } from "./kept-parts.ts"
import type { LocalFiles } from "./local-files.ts"

/** What was written down once of a recording's pictures. */
export interface RecordingPictures {
  /** The file that says when each is shown and where a run of them can begin and end, and the one with what describes them. */
  readonly index: string
  readonly sets: string
  /** What describes them, as text. Two recordings of one program have the same. */
  readonly encoder: string
  /** How large each is, in the order they are shown. */
  readonly bytes: Uint32Array
}

export interface RecordingIndexes {
  /** Made if it isn't there. Nothing for a recording whose pictures can't stand beside others. */
  pictures(recording: RecordingFile): Promise<RecordingPictures | undefined>
}

/** A recording that a film may take pictures from as they are. */
export interface CopySource extends RecordingPictures {
  readonly path: string
  readonly fingerprint: string
}

/** By the ids that an order names. */
export type CopySources = ReadonlyMap<string, CopySource>
export const NOTHING_COPIED: CopySources = new Map()

interface CopiedRecordingsDependencies {
  readonly recordings: Pick<LocalFiles, "openRecording">
  readonly indexes: RecordingIndexes
  readonly kept: Pick<KeptParts, "open" | "copying">
  /** From so many recordings with different encoders one film can take pictures. */
  readonly encodersAtMost: number
}

/** Says from which recordings finished videos take their pictures as they are. The others are drawn like everything else, and nobody hears of it. */
export class CopiedRecordings {
  readonly #deps: CopiedRecordingsDependencies

  constructor(deps: CopiedRecordingsDependencies) {
    this.#deps = deps
  }

  /** Nothing for one whose pictures don't fit beside others, or that made a file wrong before. */
  async picturesOf(recording: RecordingFile): Promise<RecordingPictures | undefined> {
    const { kept, indexes } = this.#deps
    await kept.open()
    return kept.copying(recording.facts.fingerprint) === "Wrong" ? undefined : indexes.pictures(recording)
  }

  /** Those that a film copies from. When it has more encoders than fit into its file, those with the most pictures stay. */
  async of(stretches: ExportOrder["stretches"]): Promise<CopySources> {
    const wanted = new Map<string, number>()
    for (const { fromFrame, toFrame, copied } of stretches) if (copied) wanted.set(copied.recording, (wanted.get(copied.recording) ?? 0) + toFrame - fromFrame)
    const found = await Promise.all([...wanted].map(async ([id, count]) => {
      const recording = await this.#deps.recordings.openRecording(id)
      const pictures = recording && await this.picturesOf(recording)
      return pictures ? [{ id, count, source: { ...pictures, path: recording.path, fingerprint: recording.facts.fingerprint } }] : []
    }))
    const byEncoder = Map.groupBy(found.flat(), ({ source }) => source.encoder)
    const countOf = (recordings: readonly { readonly count: number }[]) => recordings.reduce((sum, { count }) => sum + count, 0)
    const staying = [...byEncoder.values()].toSorted((one, other) => countOf(other) - countOf(one)).slice(0, this.#deps.encodersAtMost)
    return new Map(staying.flat().map(({ id, source }) => [id, source]))
  }
}
