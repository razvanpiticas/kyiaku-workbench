import { createHash } from "node:crypto"
import { mkdir, readdir, rm, rmdir, stat } from "node:fs/promises"
import { join } from "node:path"

import { FILE_NAME_LENGTH, fileNameSchema } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"

import type { PastedFiles } from "../../application/editor/local-files.ts"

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
    const path = join(folder, fileNameFor(name))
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

/** Pictures of web pages can have longer names than a file here gets. The ending stays, for it says what the file is. */
function fileNameFor(name: string): string {
  if (fileNameSchema.safeParse(name).success) return name
  const ending = name.slice(name.lastIndexOf("."))
  // Without half of a letter that takes two places, such as an emoji.
  const shortened = name.slice(0, Math.min(name.length, FILE_NAME_LENGTH) - ending.length).replace(/[\uD800-\uDBFF]$/, "") + ending
  return fileNameSchema.safeParse(shortened).success ? shortened : NAMELESS + ending
}
