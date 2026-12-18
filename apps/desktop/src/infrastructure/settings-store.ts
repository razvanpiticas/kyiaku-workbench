import { randomUUID } from "node:crypto"
import { mkdir, open, readFile, rename, rm } from "node:fs/promises"
import { dirname } from "node:path"

import { settingsSchema, type Settings } from "@workbench/contracts"

import type { SettingsStore } from "../application/preferences.ts"

/** Keeps settings.json whole: a new version replaces the old one only after it reached the disk. */
export class FileSettingsStore implements SettingsStore {
  readonly #file: string

  constructor(file: string) {
    this.#file = file
  }

  async read(): Promise<Settings> {
    const text = await this.#text()
    if (text !== undefined) return this.#parse(text)
    const settings: Settings = { schema: 1, deviceId: randomUUID(), setup: "new", large: false, enabled: false }
    await this.write(settings)
    return settings
  }

  async write(settings: Settings): Promise<void> {
    await mkdir(dirname(this.#file), { recursive: true })
    const next = `${this.#file}.${randomUUID()}.next`
    try {
      await writeSynced(next, `${JSON.stringify(settings, undefined, 2)}\n`)
      await rename(next, this.#file)
    } catch (error) {
      await rm(next, { force: true })
      throw error
    }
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

async function writeSynced(path: string, text: string): Promise<void> {
  const file = await open(path, "wx", 0o600)
  try {
    await file.writeFile(text)
    await file.sync()
  } finally {
    await file.close()
  }
}
