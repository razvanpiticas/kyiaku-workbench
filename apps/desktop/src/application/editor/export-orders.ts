import { encodingOf, FILE_ENCODINGS, fitsFormat, type ExportOrder, type LinkInput, type VideoExport } from "@workbench/contracts"

import type { ExportList } from "./export-list.ts"
import { keysOf } from "./export-plan.ts"

type Failure = Omit<LinkInput<"exports.rowFailed">, "group">

/** The page can split large orders. Nothing is scheduled or held until the last piece arrives. */
export class ExportOrders {
  readonly #begun = new Map<string, { order: ExportOrder, video: VideoExport }>()
  readonly #failed = new Map<string, Failure[]>()
  readonly #list: ExportList

  constructor(list: ExportList) {
    this.#list = list
  }

  valid(order: ExportOrder): boolean {
    const { width, height, frameRate, isFullColour = false, isHdr = false, kind = "Mp4", goesOn } = order
    if (!fitsFormat({ kind, width, height, frameRate, isFullColour, isHdr })) return false
    if (order.pictures && FILE_ENCODINGS[encodingOf(order)].form !== order.pictures.form) return false
    if (!goesOn) return true
    if (!this.#list.has(goesOn)) return false
    const stopped = this.#list.video(goesOn)
    return stopped.status === "Stopped" && stopped.projectId === order.projectId
  }

  waiting(order: ExportOrder, whoAsked: VideoExport["whoAsked"], folder: string, fileName: string, sizeBytes: number): VideoExport {
    const { id, projectId, size, filmVersion, changedSeconds, row, kind, partInWords } = order
    const video: VideoExport = {
      id, projectId, fileName, folder, size, status: "Waiting", percentDone: 0,
      secondsLeft: null, tookSeconds: null, sizeBytes, missingBytes: null, failure: null, startedAtUtc: new Date().toISOString(),
      filmVersion, whoAsked, isReported: false, isSeen: false, ...changedSeconds !== undefined && { changedSeconds },
      ...kind && { kind }, ...partInWords && { partInWords },
      ...row && { rows: { ...row, failed: this.#failures(row.group).filter(failure => failure.number !== row.number) } },
      ...keysOf(order) && { waitsFor: null },
    }
    if (order.moreToCome) this.#begun.set(id, { order, video })
    return video
  }

  add({ id, stretches, sound, moreToCome }: LinkInput<"exports.add">): { order: ExportOrder, video: VideoExport } | undefined {
    const found = this.#begun.get(id)
    if (!found) return
    for (const stretch of stretches) found.order.stretches.push(stretch)
    for (const heard of sound) found.order.sound.push(heard)
    if (moreToCome) return found
    this.#begun.delete(id)
    found.order.moreToCome = false
    return found
  }

  forget(): void {
    this.#begun.clear()
  }

  /** A row can fail before the first order arrives. Carry that explanation through to later rows. */
  rowFailed({ group, ...why }: LinkInput<"exports.rowFailed">): void {
    const failed = [...this.#failures(group).filter(row => row.number !== why.number), why].sort((a, b) => a.number - b.number)
    this.#failed.set(group, failed)
    this.#list.rows(group, rows => ({ ...rows, failed }))
  }

  advanced(row: NonNullable<ExportOrder["row"]>): void {
    const failed = this.#failures(row.group).filter(failure => failure.number !== row.number)
    this.#failed.delete(row.group)
    this.#list.rows(row.group, () => ({ ...row, failed }))
  }

  #failures(group: string): Failure[] {
    return this.#failed.get(group) ?? this.#list.videos.findLast(video => video.rows?.group === group)?.rows?.failed ?? []
  }
}
