import { rm } from "node:fs/promises"

import type { Wake } from "@workbench/contracts"
import type { HelperFolder } from "@workbench/helper/folder"
import { writeWhole } from "@workbench/helper/whole-file"

import type { WakePlan } from "../../application/routine-work.ts"

/** Tells the helper through a file in its folder, which it reads at every check-in, also after a restart or a sleep. */
export class WakeFile implements WakePlan {
  readonly #folder: HelperFolder

  constructor(folder: HelperFolder) {
    this.#folder = folder
  }

  /** The folder is there only while the member wants the helper, and nothing else may bring it back. */
  async set(at: Date | undefined): Promise<void> {
    if (at === undefined) return rm(this.#folder.wakeFile, { force: true })
    if (await this.#folder.enrolment() === undefined) return
    const wake: Wake = { schema: 1, wakeAtUtc: at.toISOString() }
    await writeWhole(this.#folder.wakeFile, JSON.stringify(wake))
  }
}
