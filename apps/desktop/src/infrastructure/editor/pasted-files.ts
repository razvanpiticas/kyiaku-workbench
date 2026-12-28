import { createHash } from "node:crypto"
import { mkdir, readdir, rm, rmdir, stat } from "node:fs/promises"
import { join } from "node:path"

import { writeWhole } from "@workbench/helper/whole-file"

import type { PastedFiles } from "../../application/editor/local-files.ts"
import { fileNameFor } from "./file-names.ts"

/** Its name in the folder of the video editor. Removing Workbench leaves it: these pictures are nowhere else. */
const PASTED_FOLDER = "pasted"
/** Letters of the hash that name a picture's own folder. */
const FOLDER_NAME_LENGTH = 16
/** What a picture is called whose own name no file can have. */
const NAMELESS = "picture"

/** Keeps pictures that were pasted. Each lies in a folder named by what it holds, so two of one name stay apart and one that is pasted twice is there once. */
export class PastedPictures implements PastedFiles {
  readonly #folder: string

  constructor(folder: string) {
    this.#folder = join(folder, PASTED_FOLDER)
  }

  async keep(name: string, bytes: Uint8Array): ReturnType<PastedFiles["keep"]> {
    const folder = join(this.#folder, createHash("sha256").update(bytes).digest("hex").slice(0, FOLDER_NAME_LENGTH))
    const path = join(folder, fileNameFor(name, NAMELESS))
    const wasThere = await stat(path).then(() => true, () => false)
    await mkdir(folder, { recursive: true })
    await writeWhole(path, bytes)
    return {
      path,
      takeBack: async () => {
        if (wasThere) return
        await rm(path)
        // The same picture may lie there under another name.
        if ((await readdir(folder)).length === 0) await rmdir(folder)
      },
    }
  }
}
