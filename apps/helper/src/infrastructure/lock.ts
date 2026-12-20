import { DatabaseSync } from "node:sqlite"

/** SQLite's result code when another process holds the file. */
const SQLITE_BUSY = 5

export interface Lock {
  release(): void
}

/**
 * Holds the file for this process alone, or returns nothing when another process has it. Node has no file lock
 * of its own. SQLite takes the system's, which disappears with the process, so a crash never leaves one behind.
 * Its journal stays in memory, because a full disk has no room for one and would refuse the lock.
 */
export function takeLock(file: string): Lock | undefined {
  const database = new DatabaseSync(file)
  try {
    database.exec("PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE")
  } catch (error) {
    database.close()
    if (error instanceof Error && "errcode" in error && error.errcode === SQLITE_BUSY) return undefined
    throw error
  }
  return { release: () => database.close() }
}
