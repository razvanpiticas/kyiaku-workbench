import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"

import { settingsSchema, type Settings } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"

import type { SettingsStore } from "../application/preferences.ts"

/** Its name in the app data folder. */
export const SETTINGS_FILE = "settings.json"

/** Keeps the settings file whole, whatever interrupts a change. */
export class FileSettingsStore implements SettingsStore {
  readonly #file: string

  constructor(file: string) {
    this.#file = file
  }

  async read(): Promise<Settings> {
    const text = await this.#text()
    if (text !== undefined) return this.#parse(text)
    const settings: Settings = { schema: 1, deviceId: randomUUID(), setup: "new", large: false, enabled: false, products: [], folders: [] }
    await this.write(settings)
    return settings
  }

  write(settings: Settings): Promise<void> {
    return writeWhole(this.#file, `${JSON.stringify(settings, undefined, 2)}\n`)
  }

  #parse(text: string): Settings {
    try {
      return settingsSchema.parse(JSON.parse(text))
    } catch {
      throw new Error(`The settings in ${this.#file} are damaged. Move that file away to start again.`)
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
