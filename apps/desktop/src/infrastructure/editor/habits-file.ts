import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { encodingSchema, type Encoding } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"
import { z } from "zod"

import type { ChosenFolder, ExportHabits } from "../../application/editor/export-folders.ts"
import type { Paces } from "../../application/editor/export-pace.ts"
import type { AskedForTools } from "../../application/editor/video-tools-row.ts"

/** Its name in the folder of the video editor. */
const HABITS_FILE = "habits.json"

const pace = z.number().positive().exactOptional()
const paces = z.object({ Pictures: pace, Sound: pace, Writing: pace })
const habitsSchema = z.object({
  place: z.uuid(),
  /** A page once asked for the video tools, so Workbench's own Settings name them. */
  askedForTools: z.boolean().default(false),
  /** Where the last video went that the founder chose a folder for. */
  exportFolder: z.object({ id: z.uuid(), path: z.string().min(1) }).optional(),
  /** How much of each kind of work a second of the last export made that had enough of it. An older Workbench doesn't say how much slower pictures are drawn beside the sound. */
  exportPace: paces.optional(),
  byEncoding: z.partialRecord(encodingSchema, paces).optional(),
})
type Habits = z.infer<typeof habitsSchema>

/** What the video editor remembers on this computer. */
export class HabitsFile implements AskedForTools, ExportHabits {
  readonly #file: string
  #habits: Promise<Habits> | undefined
  #remembering: Promise<void> = Promise.resolve()

  constructor(folder: string) {
    this.#file = join(folder, HABITS_FILE)
  }

  /** This Workbench's own random id. Studio keeps it beside a project that is edited here, and it says nothing else. */
  async place(): Promise<string> {
    return (await this.#kept()).place
  }

  /** Makes no file: until a page says hello, nothing of the video editor stands on this computer. */
  async wasAsked(): Promise<boolean> {
    const text = await this.#text()
    return text !== undefined && this.#parse(text).askedForTools
  }

  async rememberAsked(): Promise<void> {
    await this.#remember({ askedForTools: true })
  }

  async exportFolder(): Promise<ChosenFolder | undefined> {
    return (await this.#kept()).exportFolder
  }

  async rememberExportFolder(exportFolder: ChosenFolder): Promise<void> {
    await this.#remember({ exportFolder })
  }

  async exportPaces(encoding: Encoding = "Mp4"): Promise<Partial<Paces> | undefined> {
    const habits = await this.#kept()
    return encoding === "Mp4" ? habits.exportPace : habits.byEncoding?.[encoding]
  }

  async rememberExportPaces(exportPace: Partial<Paces>, encoding: Encoding = "Mp4"): Promise<void> {
    if (encoding === "Mp4") await this.#remember({ exportPace })
    else await this.#remember({ byEncoding: { ...(await this.#kept()).byEncoding, [encoding]: exportPace } })
  }

  /** One after the other: two at once would each write what they know, and the first one's habit would be lost. */
  #remember(habit: Partial<Habits>): Promise<void> {
    const remembered = this.#remembering.then(async () => {
      const habits = { ...await this.#kept(), ...habit }
      await this.#write(habits)
      this.#habits = Promise.resolve(habits)
    })
    this.#remembering = remembered.catch(() => undefined)
    return remembered
  }

  /** Two pages that say hello at once must hear the same habits. */
  #kept(): Promise<Habits> {
    this.#habits ??= this.#read().catch((error: unknown) => {
      this.#habits = undefined
      throw error
    })
    return this.#habits
  }

  async #read(): Promise<Habits> {
    const text = await this.#text()
    if (text !== undefined) return this.#parse(text)
    const habits: Habits = { place: randomUUID(), askedForTools: false }
    await this.#write(habits)
    return habits
  }

  #write(habits: Habits): Promise<void> {
    return writeWhole(this.#file, `${JSON.stringify(habits, undefined, 2)}\n`)
  }

  #parse(text: string): Habits {
    try {
      return habitsSchema.parse(JSON.parse(text))
    } catch {
      throw new Error(`The habits in ${this.#file} are damaged. Move that file away to start again.`)
    }
  }

  async #text(): Promise<string | undefined> {
    try {
      return await readFile(this.#file, "utf8")
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
      throw error
    }
  }
}
