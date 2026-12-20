import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { writeWhole } from "@workbench/helper/whole-file"
import { catalogueSchema } from "@workbench/products"
import { z } from "zod"

const fileSchema = z.object({
  account: z.string().min(1),
  /** When the product said so, in milliseconds since 1970. */
  at: z.number(),
  catalogue: catalogueSchema,
})
export type KeptCatalogue = z.infer<typeof fileSchema>

/**
 * What each product offered last, and to which account. Only descriptions of tools, and nothing that gives access. An
 * agent that never asks for its tools a second time, as Codex does, gets them this way before anybody signed in.
 */
export class CatalogueStore {
  readonly #folder: string

  constructor(folder: string) {
    this.#folder = folder
  }

  async read(product: string): Promise<KeptCatalogue | undefined> {
    try {
      return fileSchema.parse(JSON.parse(await readFile(this.#file(product), "utf8")))
    } catch {
      // The product says it again, so a missing or damaged file costs only a moment.
      return undefined
    }
  }

  write(product: string, kept: KeptCatalogue): Promise<void> {
    return writeWhole(this.#file(product), JSON.stringify(kept))
  }

  #file(product: string): string {
    return join(this.#folder, `${product}.json`)
  }
}
