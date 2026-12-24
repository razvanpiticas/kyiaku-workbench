import { readdir, stat } from "node:fs/promises"
import { join } from "node:path"

/** The bytes of all files in a folder, at any depth. */
export async function folderSize(folder: string): Promise<number> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true })
  const sizes = await Promise.all(entries.filter(entry => entry.isFile()).map(async entry => (await stat(join(entry.parentPath, entry.name))).size))
  return sizes.reduce((total, size) => total + size, 0)
}
