import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { writeWhole } from "@workbench/helper/whole-file"

/** Its name in the folder of the video editor. */
const PICTURES_FOLDER = "projects"

/** The picture of each project for the list, as the page drew it when the project was open last. */
export class ProjectPictures {
  readonly #folder: string

  constructor(folder: string) {
    this.#folder = join(folder, PICTURES_FOLDER)
  }

  /** Nothing for a project that was never open on this computer. */
  read(project: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
    return readFile(this.#file(project)).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
      throw error
    })
  }

  write(project: string, jpeg: Uint8Array): Promise<void> {
    return writeWhole(this.#file(project), jpeg)
  }

  /** The project is a checked id, never a name. */
  #file(project: string): string {
    return join(this.#folder, `${project}.jpg`)
  }
}
