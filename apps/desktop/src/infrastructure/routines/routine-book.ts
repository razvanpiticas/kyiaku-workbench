import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { writeWhole } from "@workbench/helper/whole-file"
import { runnerRoutineSchema } from "@workbench/products"
import { z } from "zod"

import type { RoutineBook, RoutineReading } from "../../application/routines.ts"

/** The file as Workbench reads it. */
const fileSchema = z.object({
  schema: z.literal(1),
  sources: z.record(z.string(), z.object({
    account: z.object({ id: z.string().min(1), name: z.string().min(1) }),
    readAtUtc: z.iso.datetime(),
    routines: z.array(runnerRoutineSchema),
  })),
})
type Book = z.infer<typeof fileSchema>

/** What each product listed last, in one file that only this member can read. It gives no access to anything. */
export class RoutineBookFile implements RoutineBook {
  readonly #file: string
  readonly #now: () => Date
  #sources: Promise<Book["sources"]> | undefined

  constructor(folder: string, now: () => Date) {
    this.#file = join(folder, "routines", "book.json")
    this.#now = now
  }

  async read(): Promise<ReadonlyMap<string, RoutineReading>> {
    return new Map(Object.entries(await this.#known()))
  }

  /** What was written counts from now on, also when the disk refuses it. */
  async write(source: string, { account, routines }: RoutineReading): Promise<void> {
    const sources = { ...await this.#known(), [source]: { account, readAtUtc: this.#now().toISOString(), routines: z.array(runnerRoutineSchema).parse(routines) } }
    this.#sources = Promise.resolve(sources)
    const book: Book = { schema: 1, sources }
    await writeWhole(this.#file, `${JSON.stringify(book, undefined, 2)}\n`)
  }

  /** The file is this program's alone, so it is read once. */
  #known(): Promise<Book["sources"]> {
    // The products say it again, so a missing or damaged file costs little: the rows of a signed-out page, and starts until the page is read again.
    this.#sources ??= readFile(this.#file, "utf8").then(text => fileSchema.parse(JSON.parse(text)).sources).catch(() => ({}))
    return this.#sources
  }
}
