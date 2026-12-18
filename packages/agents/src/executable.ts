import { constants } from "node:fs"
import { access, stat } from "node:fs/promises"
import { delimiter, join } from "node:path"

import type { Environment } from "./host.ts"

/** Finds a command the way the member's shell does, then in the publisher's own install folder. */
export async function findExecutable(name: string, env: Environment, publisherFolders: readonly string[]): Promise<string | undefined> {
  const folders = [...(readVariable(env, "PATH") ?? "").split(delimiter).filter(Boolean), ...publisherFolders]
  const suffixes = process.platform === "win32"
    ? (readVariable(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map(suffix => suffix.toLowerCase())
    : [""]
  for (const folder of folders) {
    for (const suffix of suffixes) {
      const candidate = join(folder, name + suffix)
      if (await isExecutable(candidate)) return candidate
    }
  }
  return undefined
}

/** Windows variable names ignore case, but a copied environment object does not. */
export function readVariable(env: Environment, name: string): string | undefined {
  if (process.platform !== "win32") return env[name]
  const key = Object.keys(env).find(candidate => candidate.toUpperCase() === name.toUpperCase())
  return key === undefined ? undefined : env[key]
}

export function requireVariable(env: Environment, name: string): string {
  const value = readVariable(env, name)
  if (!value) throw new Error(`${name} is missing from the shell environment`)
  return value
}

export function homeFolder(env: Environment): string {
  return requireVariable(env, process.platform === "win32" ? "USERPROFILE" : "HOME")
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false
    await access(path, constants.X_OK)
    return true
  } catch {
    // A missing or unreadable candidate only means the search continues.
    return false
  }
}
