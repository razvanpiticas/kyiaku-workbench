import { readFile } from "node:fs/promises"

import { wakeSchema } from "@workbench/contracts"

import type { WakeTimes } from "../application/wake.ts"

/** The desktop's word on when it wants to be started. It outlives a restart and a sleep of the computer. */
export class WakeFile implements WakeTimes {
  readonly #file: string

  constructor(file: string) {
    this.#file = file
  }

  /** A damaged one names no time. The desktop writes it whole, so that takes a fault of the disk, and its next start replaces it. */
  async next(): Promise<Date | undefined> {
    const text = await readFile(this.#file, "utf8").catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
      throw error
    })
    if (text === undefined) return undefined
    try {
      return new Date(wakeSchema.parse(JSON.parse(text)).wakeAtUtc)
    } catch {
      return undefined
    }
  }
}
