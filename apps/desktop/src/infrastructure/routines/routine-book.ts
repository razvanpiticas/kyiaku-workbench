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
  #sources: Book["sources"] = {}

  constructor(folder: string, now: () => Date) {
    this.#file = join(folder, "routines", "book.json")
    this.#now = now
  }

  async read(): Promise<ReadonlyMap<string, RoutineReading>> {
    try {
      this.#sources = fileSchema.parse(JSON.parse(await readFile(this.#file, "utf8"))).sources
    } catch {
      // The products say it again, so a missing or damaged file costs only the rows of a signed-out page.
      this.#sources = {}
    }
    return new Map(Object.entries(this.#sources))
  }

  async write(source: string, { account, routines }: RoutineReading): Promise<void> {
    this.#sources = { ...this.#sources, [source]: { account, readAtUtc: this.#now().toISOString(), routines: z.array(runnerRoutineSchema).parse(routines) } }
    const book: Book = { schema: 1, sources: this.#sources }
    await writeWhole(this.#file, `${JSON.stringify(book, undefined, 2)}\n`)
  }
}
