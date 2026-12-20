import { readFile } from "node:fs/promises"

import { profileSchema } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"
import { z } from "zod"

/** Nobody can look up a delete whose agent lost its access, so it isn't asked about for ever. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000

const sentSchema = z.strictObject({
  product: z.string().min(1),
  /** The agent whose access sent it. */
  profile: profileSchema,
  account: z.string().min(1),
  project: z.string().min(1),
  record: z.string().min(1),
  /** The short name people use for the record. Its title is content, so it isn't kept. */
  code: z.string().min(1),
  /** The run or change set that the delete belongs to. */
  key: z.string().min(1),
  sentAtUtc: z.iso.datetime(),
})
export type SentDelete = z.infer<typeof sentSchema>

/** The approved deletes whose outcome nobody knows yet, on disk, so that they can be looked up after Workbench closed. */
export class SentDeletes {
  readonly #file: string
  readonly #failed: (error: unknown) => void
  #all: readonly SentDelete[]
  #saving: Promise<void> = Promise.resolve()
  /** Nobody sees an outcome any more. */
  #leaving = false

  private constructor(file: string, failed: (error: unknown) => void, all: readonly SentDelete[]) {
    this.#file = file
    this.#failed = failed
    this.#all = all
  }

  /** A file that can't be read names nothing that could be looked up. */
  static async load(file: string, now: Date, failed: (error: unknown) => void): Promise<SentDeletes> {
    let all: readonly SentDelete[] = []
    try {
      all = z.array(sentSchema).parse(JSON.parse(await readFile(file, "utf8")))
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) failed(error)
    }
    return new SentDeletes(file, failed, all.filter(({ sentAtUtc }) => now.getTime() - Date.parse(sentAtUtc) < KEEP_MS))
  }

  get all(): readonly SentDelete[] {
    return this.#all
  }

  /** Rejects when it can't be kept. */
  async add(sent: SentDelete): Promise<void> {
    const before = this.#all
    this.#all = [...before, sent]
    try {
      await this.#save()
    } catch (error) {
      this.#all = before
      throw error
    }
  }

  /** Workbench closes. What ends from now on stays noted, so that the next start looks it up again and shows it. */
  leave(): void {
    this.#leaving = true
  }

  /** Its outcome is known. One that stays in the file is only looked up once more. */
  async remove(key: string): Promise<void> {
    if (this.#leaving || !this.#all.some(sent => sent.key === key)) return
    this.#all = this.#all.filter(sent => sent.key !== key)
    await this.#save().catch(this.#failed)
  }

  /** One write at a time, each with everything that is known by then. */
  #save(): Promise<void> {
    const saved = this.#saving.then(() => writeWhole(this.#file, JSON.stringify(this.#all)))
    this.#saving = saved.catch(() => undefined)
    return saved
  }
}
