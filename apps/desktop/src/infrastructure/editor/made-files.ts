import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { copyFile, lstat, mkdir, readFile, rm, rmdir, readdir } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, parse, posix, relative, resolve } from "node:path"

import { scenePathSchema, type PutSceneFilesInput } from "@workbench/contracts"
import { fingerprintOf } from "@workbench/video-engine/fingerprint"

import type { ReadSceneFile } from "../../application/editor/file-kinds.ts"
import { checkSize, FolderRefusal, type SceneSources, type SceneText } from "../../application/editor/scene-files.ts"
import type { MadeFilePlace } from "../../application/editor/scene-folder.ts"

const CODE = /\.(?:html?|css|[cm]?js|json|svg|glsl)$/i
const FINGERPRINT = /^[a-f0-9]{64}$/
const FOLDER_LETTERS = 16
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

/** A private copy has a name of its own. A name from the folder or list of the member never decides where a copy is written or removed. */
export class MadeFiles implements MadeFilePlace {
  readonly #folder: string

  constructor(folder: string) {
    this.#folder = resolve(folder, "made")
  }

  async sources({ from, to, keepHere = [], asVoice = [] }: PutSceneFilesInput, signal: AbortSignal): Promise<SceneSources> {
    const files = new Map<string, SceneText | { readonly local: string, readonly asVoice: boolean }>()
    const add = async (local: string, name: string) => {
      signal.throwIfAborted()
      const path = to ? to + "/" + name : name
      if (!scenePathSchema.safeParse(path).success) throw new FolderRefusal("Give each file a name that can be used in a page's address.")
      if (files.has(path)) throw new FolderRefusal("Two files would be called “" + path + "”. Give one another name.")
      const found = await lstat(local)
      if (found.isDirectory()) {
        for (const child of await readdir(local)) await add(join(local, child), name + "/" + child)
        return
      }
      if (!found.isFile()) throw new FolderRefusal("“" + path + "” must be a file of its own. Copy it here instead of linking it.")
      if (CODE.test(name) && !keepHere.some(pattern => posix.matchesGlob(name, pattern))) {
        checkSize(path, found.size)
        files.set(path, code(path, await readFile(local, { signal })))
      } else files.set(path, { local, asVoice: asVoice.includes(name) })
    }

    for (const given of typeof from === "string" ? [from] : from ?? []) {
      if (!isAbsolute(given) || /^[/\\]{2}/.test(given) || !relative(parse(given).root, given)) {
        throw new FolderRefusal("Give the full path to a file or a folder of your own on this computer.")
      }
      const root = resolve(given)
      try {
        signal.throwIfAborted()
        if ((await lstat(root)).isDirectory()) {
          for (const name of await readdir(root)) await add(join(root, name), name)
        } else await add(root, basename(root))
      } catch (error) {
        if (error instanceof FolderRefusal || signal.aborted) throw error
        throw new FolderRefusal("Couldn't read “" + basename(root) + "”. Check that the files are still there and can be opened.", { cause: error })
      }
    }
    for (const name of asVoice) {
      const file = files.get(to ? to + "/" + name : name)
      if (!file || !("local" in file)) throw new FolderRefusal("Name a sound in this folder for the voice “" + name + "”.")
    }
    return files
  }

  async keep(file: ReadSceneFile, signal: AbortSignal): Promise<{ file: ReadSceneFile, isNew: boolean }> {
    const { fingerprint, sizeBytes } = file.facts
    const path = this.#path(fingerprint)
    const folder = dirname(path)
    signal.throwIfAborted()
    await mkdir(folder, { recursive: true })
    await this.#checkFolder(folder)
    let isNew = false
    try {
      // FICLONE copies normally where the filesystem cannot share unchanged data. EXCL also refuses a link at the destination.
      await copyFile(file.path, path, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
      isNew = true
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error
    }
    try {
      signal.throwIfAborted()
      const found = await lstat(path)
      if (!found.isFile() || found.size !== sizeBytes || await fingerprintOf(path) !== fingerprint) {
        throw new FolderRefusal("“" + file.name + "” changed while it was being copied. Send the finished file again.")
      }
      return { file: { ...file, path, changedAtMs: found.mtimeMs }, isNew }
    } catch (error) {
      if (isNew) await this.remove(path)
      throw error
    }
  }

  async remove(path: string): Promise<void> {
    if (path !== this.#path(basename(path))) throw new Error("Not a private copy")
    const folder = dirname(path)
    try {
      await this.#checkFolder(folder)
      await rm(path, { force: true })
      await rmdir(folder)
    } catch (error) {
      if (!hasCode(error, "ENOENT") && !hasCode(error, "ENOTEMPTY")) throw error
    }
  }

  #path(fingerprint: string): string {
    if (!FINGERPRINT.test(fingerprint)) throw new Error("A private copy needs a fingerprint")
    return join(this.#folder, fingerprint.slice(0, FOLDER_LETTERS), fingerprint)
  }

  async #checkFolder(folder: string): Promise<void> {
    if (!(await lstat(this.#folder)).isDirectory() || !(await lstat(folder)).isDirectory()) throw new Error("The folder for private copies must be a folder of its own")
  }
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code
}

function code(path: string, bytes: Uint8Array): SceneText {
  checkSize(path, bytes.byteLength)
  try {
    return { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.byteLength, text: decoder.decode(bytes) }
  } catch (error) {
    throw new FolderRefusal("“" + path + "” isn't UTF-8. Save it as UTF-8 or name it in keepHere.", { cause: error })
  }
}
