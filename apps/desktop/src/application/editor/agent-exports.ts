import type { ExportVideoInput, LinkEvent, VideoExport } from "@workbench/contracts"

type Rows = Exclude<ExportVideoInput["rows"], string | undefined>
export interface RowSource {
  read(source: Rows | string, signal: AbortSignal): Promise<Rows>
}

/** An export as an agent hears of it. */
export type ExportReport = Pick<VideoExport, "status" | "fileName" | "folder" | "percentDone" | "secondsLeft" | "tookSeconds" | "failure" | "missingBytes" | "kind" | "atScene" | "rows" | "partInWords" | "reached"> & {
  readonly exportId: string
  /** How much of the video was drawn for it. Null until the file is there, as the time it took. */
  readonly secondsMadeAgain: number | null
}

export type AgentExport = Extract<LinkEvent, { kind: "agentExport" }>

/** No file names from the computer go to the page. */
export async function exportEvent(input: ExportVideoInput, request: string, source: RowSource, signal: AbortSignal): Promise<AgentExport> {
  const { projectId, fileName, size, kind, picturesASecond, isHdr, isFullColour, part, rows, values, nameBy } = input
  return {
    kind: "agentExport", projectId, request, fileName: fileName ?? null, size: size ?? null,
    ...kind && { fileKind: kind }, ...picturesASecond && { frameRate: picturesASecond },
    ...isHdr !== undefined && { isHdr }, ...isFullColour !== undefined && { isFullColour }, ...part && { part },
    ...rows && { rows: await source.read(rows, signal) }, ...values && { values }, ...nameBy && { nameBy },
  }
}

export function isUnderWay(video: VideoExport | undefined): boolean {
  return video?.status === "Waiting" || video?.status === "Running"
}

export function reportOf(video: VideoExport): ExportReport {
  const { id, status, fileName, folder, percentDone, secondsLeft, tookSeconds, madeSeconds, failure, missingBytes, kind, atScene, rows, reached, partInWords } = video
  const secondsMadeAgain = madeSeconds === undefined ? null : Math.round(madeSeconds * 10) / 10
  return { exportId: id, status, fileName, folder, percentDone, secondsLeft, tookSeconds, secondsMadeAgain, failure, missingBytes, kind, atScene, rows, reached, partInWords }
}
