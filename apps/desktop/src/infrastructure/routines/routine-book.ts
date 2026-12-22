import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { writeWhole } from "@workbench/helper/whole-file"
import { runnerRoutineSchema } from "@workbench/products"
import { z } from "zod"

import type { BookedRoutines, RoutineBook } from "../../application/routine-book.ts"

/** The file as Workbench reads it. */
const fileSchema = z.object({
  schema: z.literal(1),
  sources: z.record(z.string(), z.object({
    account: z.object({ id: z.string().min(1), name: z.string().min(1) }),
    readAtUtc: z.iso.datetime(),
    routines: z.array(runnerRoutineSchema),
    notStarted: z.array(z.object({ routineId: z.uuid(), projectId: z.uuid().nullable(), scheduledForUtc: z.iso.datetime({ offset: true }), reason: z.literal("SignedOut") })),
  })),
})
type Book = z.infer<typeof fileSchema>

/** What each product listed last, in one file that only this member can read. It gives no access to anything. */
export class RoutineBookFile implements RoutineBook {
  readonly #file: string
  readonly #now: () => Date
  #sources: Book["sources"]
  #writing: Promise<unknown> = Promise.resolve()

  private constructor(file: string, now: () => Date, sources: Book["sources"]) {
    this.#file = file
    this.#now = now
    this.#sources = sources
  }

  /** The file is this program's alone, so it is read once. */
  static async open(folder: string, now: () => Date): Promise<RoutineBookFile> {
    const file = join(folder, "routines", "book.json")
    // The products say it again, so a missing or damaged file costs little: the rows of a signed-out page, and starts until the page is read again.
    return new RoutineBookFile(file, now, await readFile(file, "utf8").then(text => fileSchema.parse(JSON.parse(text)).sources).catch(() => ({})))
  }

  read(): ReadonlyMap<string, BookedRoutines> {
    return new Map(Object.entries(this.#sources))
  }

  /** The page and the runner write by turns, each time the whole book as it is then. */
  write(source: string, { account, routines, notStarted }: BookedRoutines): Promise<void> {
    this.#sources = { ...this.#sources, [source]: { account, readAtUtc: this.#now().toISOString(), routines: z.array(runnerRoutineSchema).parse(routines), notStarted: [...notStarted] } }
    const written = this.#writing.catch(() => undefined).then(() => writeWhole(this.#file, `${JSON.stringify({ schema: 1, sources: this.#sources } satisfies Book, undefined, 2)}\n`))
    this.#writing = written
    return written
  }
}
