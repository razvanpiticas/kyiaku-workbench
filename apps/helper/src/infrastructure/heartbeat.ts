import { open } from "node:fs/promises"

import type { Heartbeat } from "../application/presence.ts"

/** The file's own change time is the last check-in, so a reader never finds a half-written one. */
export class FileHeartbeat implements Heartbeat {
  readonly #file: string

  constructor(file: string) {
    this.#file = file
  }

  /** Fails when the helper's folder is gone, which is how a helper learns that nobody wants it any more. */
  async beat(at: Date): Promise<void> {
    const file = await open(this.#file, "a", 0o600)
    try {
      await file.utimes(at, at)
    } finally {
      await file.close()
    }
  }
}
