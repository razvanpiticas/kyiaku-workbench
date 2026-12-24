import { stat, statfs } from "node:fs/promises"
import { dirname } from "node:path"

// Electron's own fs takes every app.asar for a folder, which would leave the files of a version behind.
import { promises as originalFs } from "original-fs"

/** Bytes this member can still save where the folder is. */
export async function freeBytes(folder: string): Promise<number> {
  const { bavail, frsize } = await statfs(folder)
  return bavail * frsize
}

/** The folder itself, or the nearest one above it that is there. Nothing when its disk isn't there. */
export async function nearestFolder(folder: string): Promise<string | undefined> {
  for (let path = folder; ; path = dirname(path)) {
    const found = await stat(path).catch(() => undefined)
    if (found?.isDirectory()) return path
    if (dirname(path) === path) return undefined
  }
}

/** Whether what is saved in one folder takes room from the other. A folder counts from the nearest one above it that is there. */
export async function isSameDisk(one: string, other: string): Promise<boolean> {
  const [first, second] = await Promise.all([one, other].map(async folder => {
    const nearest = await nearestFolder(folder)
    return nearest === undefined ? undefined : (await stat(nearest)).dev
  }))
  return first !== undefined && first === second
}

/** Removes a folder with everything in it. One that isn't there is gone already. */
export async function removeFolder(folder: string): Promise<void> {
  await originalFs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
