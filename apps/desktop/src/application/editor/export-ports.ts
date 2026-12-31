import type { ExportKind, ExportOrder, VideoExport } from "@workbench/contracts"

import type { ComputerFolders } from "./export-folders.ts"

/** An export as it is kept on this computer. */
export interface KeptExport {
  readonly video: VideoExport
  /** The folder that the file goes to. It never leaves Workbench. */
  readonly path: string
  /** A stopped file is planned anew, with its parts held for it meanwhile. */
  readonly order?: ExportOrder
  readonly heldKeys?: readonly string[]
}

export interface ExportStore {
  read(): Promise<readonly KeptExport[]>
  write(exports: readonly KeptExport[]): Promise<void>
  /** The folder for what isn't kept of one export: the parts that have no place among the kept ones. It is there from now on. */
  folder(id: string): Promise<string>
  removeFolder(id: string): Promise<void>
  /** Where a stretch and a part of the sound lie in it. */
  stretchFile(folder: string, index: number): string
  soundFile(folder: string, index: number): string
  move(from: string, to: string): Promise<void>
  freeBytes(): Promise<number>
  isOnDiskOf(path: string): Promise<boolean>
}

/** The files of an export in the founder's folder. */
export interface FinishedFiles extends Pick<ComputerFolders, "nameOf" | "canSave" | "freeBytes" | "takenNames"> {
  /** Makes the folder when it isn't there yet. */
  makeFolder(path: string): Promise<void>
  /** What the files are called until they are whole. */
  parts(path: string, name: string, kind?: ExportKind): { readonly video: string, readonly srt: string, readonly vtt: string }
  /** Gives the whole files their names, over older ones of that name, and answers how large the video is. Rejects with `FileInUse`. */
  keep(path: string, partName: string, name: string, kind?: ExportKind): Promise<number>
  removeParts(path: string, name: string, kind?: ExportKind): Promise<void>
  /** Opens the folder with the file picked. */
  show(path: string, name: string, kind?: ExportKind): Promise<void>
  /** Opens the file in the computer's own player. False when it isn't there. */
  play(path: string, name: string, kind?: ExportKind): Promise<boolean>
}

/** The older file is open in another program, so nothing can take its place. */
export class FileInUse extends Error {}
