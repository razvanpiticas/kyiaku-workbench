import { statfs } from "node:fs/promises"

/** How ffmpeg and Node say that nothing more fits on a disk. */
const FFMPEG_SAYS = /No space left on device/i
const NODE_SAYS = "ENOSPC"
/** With less than this on it a disk counts as full. */
const LEAST_BYTES = 1_000_000

export function isFullDisk(error: unknown): boolean {
  return error instanceof Error && ("code" in error && error.code === NODE_SAYS || FFMPEG_SAYS.test(error.message))
}

/** Rejects as a full disk does when next to nothing fits on the one a folder is on. */
export async function requireRoom(folder: string): Promise<void> {
  const { bavail, frsize } = await statfs(folder)
  if (bavail * frsize < LEAST_BYTES) throw Object.assign(new Error("The disk is full"), { code: NODE_SAYS })
}
