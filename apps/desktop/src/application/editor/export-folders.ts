import type { Answer, Encoding, ExportFolder } from "@workbench/contracts"

import { filmSpeedOf, type Paces } from "./export-pace.ts"

/** The folders of this computer, as far as an export needs them. */
export interface ComputerFolders {
  /** Where finished videos go until the founder chooses another folder. It is made with the first of them. */
  readonly first: string
  /** Opens the computer's own window. Nothing when it was closed. */
  choose(): Promise<string | undefined>
  /** What the founder reads: the folder's name, and the one above it where that helps. */
  nameOf(path: string): string
  /** Tries it with a file that is gone again afterwards. A folder that isn't there yet is judged by the one that will hold it. */
  canSave(path: string): Promise<boolean>
  /** Nothing when its disk isn't there, or when the computer doesn't say. */
  freeBytes(path: string): Promise<number | undefined>
  /** The names that a video or its subtitles have in it, without their endings. */
  takenNames(path: string): Promise<readonly string[]>
}

/** What this computer remembers of the exports before. */
export interface ExportHabits {
  exportFolder(): Promise<ChosenFolder | undefined>
  rememberExportFolder(folder: ChosenFolder): Promise<void>
  /** How fast this computer makes each part of an export, as far as one had enough of it. */
  exportPaces(encoding?: Encoding): Promise<Partial<Paces> | undefined>
  rememberExportPaces(paces: Partial<Paces>, encoding?: Encoding): Promise<void>
}

export interface ChosenFolder {
  /** Says nothing about the place. */
  readonly id: string
  readonly path: string
}

interface ExportFoldersDependencies {
  readonly computer: ComputerFolders
  readonly habits: ExportHabits
  readonly newId: () => string
  /** The names of files that are still to come into a folder. */
  readonly promised: (path: string) => readonly string[]
}

/** What the page calls the folder that nobody chose. */
const FIRST_ID = "first"

/** The folders that the founder gave to the exports. The page learns their names and never their places. */
export class ExportFolders {
  readonly #deps: ExportFoldersDependencies
  /** Every folder that a page was told of since Workbench started. */
  readonly #told = new Map<string, string>()

  constructor(deps: ExportFoldersDependencies) {
    this.#deps = deps
  }

  /** The folder that was used last. */
  async usual(): Promise<ExportFolder> {
    const { computer, habits } = this.#deps
    return this.#tell(await habits.exportFolder() ?? { id: FIRST_ID, path: computer.first })
  }

  /** Lets the founder choose another one, which is the usual one from then on. */
  async choose(): Promise<Answer<ExportFolder>> {
    const { computer, habits, newId } = this.#deps
    const path = await computer.choose()
    if (path === undefined) return { ok: false, problem: { code: "Closed" } }
    const chosen = { id: newId(), path }
    await habits.rememberExportFolder(chosen)
    return { ok: true, value: await this.#tell(chosen) }
  }

  /** Where a folder is that a page was told of. */
  at(id: string): string | undefined {
    return this.#told.get(id)
  }

  async #tell({ id, path }: ChosenFolder): Promise<ExportFolder> {
    const { computer, habits, promised } = this.#deps
    this.#told.set(id, path)
    const [canSave, freeBytes, taken, paces] = await Promise.all([computer.canSave(path), computer.freeBytes(path), computer.takenNames(path), habits.exportPaces()])
    return { id, name: computer.nameOf(path), freeBytes: freeBytes ?? 0, canSave, takenNames: [...taken, ...promised(path)], speed: filmSpeedOf(paces) }
  }
}
