import { constants } from "node:fs"
import { copyFile, lstat, mkdir, realpath } from "node:fs/promises"
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path"

import { scenePathSchema, type GetSceneFilesInput } from "@workbench/contracts"

import type { GotFolder, ProjectAssets, TakeFolder } from "../../application/editor/agent-files.ts"
import type { LocalFiles } from "../../application/editor/local-files.ts"
import { FolderRefusal, inBatches, type SceneFileAccess } from "../../application/editor/scene-files.ts"

const RESERVED = /^(?:aux|prn|nul|con|com[1-9]|lpt[1-9])(?:\.|$)|[. ]$/i

/** A destination must be a local directory, all the way down. Never follow a link when taking a file out. */
async function directory(parent: string, names: readonly string[]): Promise<string> {
  let here = parent
  for (const name of names) {
    if (process.platform === "win32" && RESERVED.test(name)) throw new FolderRefusal("A name in this path can't be used on this computer.")
    here = join(here, name)
    try {
      await mkdir(here, { mode: 0o700 })
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
    }
    if (!(await lstat(here)).isDirectory() || relative(here, await realpath(here))) throw new FolderRefusal("Use a folder of its own. This path contains a link or a file.")
  }
  return here
}

async function destination(into: string): Promise<string> {
  const full = resolve(into)
  const { root } = parse(full)
  if (!isAbsolute(into) || /^[/\\]{2}/.test(into) || !relative(root, full)) throw new FolderRefusal("Give the full path to a folder of your own on this computer.")
  try {
    return await directory(root, relative(root, full).split(sep))
  } catch (error) {
    if (error instanceof FolderRefusal) throw error
    throw new FolderRefusal("Couldn't make or open this folder. Give a folder of your own.", { cause: error })
  }
}

/** A snapshot of one project. Code can come from Studio, other bytes never leave this computer. */
export class SceneCopies implements TakeFolder {
  readonly #files: Pick<LocalFiles, "here" | "open">
  readonly #code: SceneFileAccess

  constructor(files: Pick<LocalFiles, "here" | "open">, code: SceneFileAccess) {
    this.#files = files
    this.#code = code
  }

  async get({ projectId, paths, into }: GetSceneFilesInput, { folder = {}, files = [] }: ProjectAssets, signal: AbortSignal): Promise<GotFolder> {
    signal.throwIfAborted()
    const root = await destination(into)
    const wanted = [...new Set(paths ?? Object.keys(folder))]
    const byId = new Map(files.map(file => [file.id, file.fingerprint]))
    const here = await this.#files.here([...byId.values()])
    const missing = new Set<string>()
    const refused = new Map<string, string>()
    await inBatches(wanted, async path => {
      signal.throwIfAborted()
      try {
        if (!scenePathSchema.safeParse(path).success) throw new FolderRefusal("This is not a project path.")
        const item = Object.hasOwn(folder, path) && folder[path]
        if (!item) {
          missing.add(path)
          return
        }
        let source: string | undefined
        if ("code" in item) source = await this.#code.read(projectId, item.code, signal)
        else {
          const key = byId.get(item.fileId)
          const local = key && here[key]
          if (local && !local.isMissing) {
            const found = await this.#files.open(local.id)
            if (found && found.facts.fingerprint === key) source = found.path
          }
        }
        if (!source) {
          missing.add(path)
          return
        }
        const names = path.split("/")
        const name = names.pop()
        if (!name || process.platform === "win32" && RESERVED.test(name)) throw new FolderRefusal("This name can't be used on this computer.")
        const target = await directory(root, names)
        signal.throwIfAborted()
        await copyFile(source, join(target, name), constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
      } catch (error) {
        signal.throwIfAborted()
        const taken = error instanceof Error && "code" in error && error.code === "EEXIST"
        refused.set(path, error instanceof FolderRefusal ? error.message : taken ? "A file with this name is there already." : "Couldn't copy this file.")
      }
    })
    return {
      files: wanted.filter(path => !missing.has(path) && !refused.has(path)),
      missing: wanted.filter(path => missing.has(path)),
      refused: wanted.flatMap(path => refused.has(path) ? [{ path, why: refused.get(path) ?? "" }] : []),
    }
  }
}
