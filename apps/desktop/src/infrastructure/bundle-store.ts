import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, stat, statfs, writeFile } from "node:fs/promises"
import { dirname, join, sep } from "node:path"

import { bundlesSchema, type Bundles } from "@workbench/contracts"
import { takeLock, type Lock } from "@workbench/helper/lock"
import { writeWhole } from "@workbench/helper/whole-file"
import type { Layout } from "@workbench/packaging/layout"
// Electron's own fs takes every app.asar for a folder, which would leave the files of a version behind.
import { promises as originalFs } from "original-fs"

import type { UpdateStore } from "../application/updates.ts"
import { proven } from "../domain/versions.ts"
import { expecting } from "./expected-problems.ts"
import { endHelpersIn, endProgramsIn } from "./running-programs.ts"

type Known = Omit<Bundles, "schema">

const STATE = "bundles.json"
const PROVEN = "proven"
const LOCK_POLL_MS = 100

/** The versions beside the installed one. Every version is a whole app with its own helper. */
export class BundleStore implements UpdateStore {
  readonly #installed: string
  readonly #folder: string
  readonly #layout: Layout

  /** Takes the program the system installed, whichever version runs now. */
  constructor(installed: string, layout: Layout) {
    this.#installed = installed
    this.#folder = layout.versions(installed)
    this.#layout = layout
  }

  /**
   * The version's own mark decides over the record: a full disk can refuse the record of a trial that went well, and
   * stay full for many starts.
   */
  async read(): Promise<Known> {
    const known = await this.#recorded()
    return known.trial !== undefined && await this.isProven(known.trial) ? proven(known) : known
  }

  /** A record that can't be read counts as none, so the installed version always starts. */
  async #recorded(): Promise<Known> {
    const text = await readFile(join(this.#folder, STATE), "utf8").catch((error: unknown) => {
      if (isMissing(error)) return "{\"schema\":1}"
      throw error
    })
    try {
      const { schema: _schema, ...known } = bundlesSchema.parse(JSON.parse(text))
      return known
    } catch {
      return {}
    }
  }

  /** Only for the holder of the lock. */
  async write(known: Known): Promise<void> {
    await writeWhole(join(this.#folder, STATE), `${JSON.stringify({ schema: 1, ...known }, undefined, 2)}\n`)
  }

  /** Held for as long as a new version is being tried. Returns nothing while somebody else has it. */
  async lock(): Promise<Lock | undefined> {
    await mkdir(this.#folder, { recursive: true, mode: 0o700 })
    return takeLock(join(this.#folder, "lock"))
  }

  change(transition: (known: Known) => Known, signal: AbortSignal): Promise<Known> {
    return expecting(() => this.#change(transition, signal))
  }

  async #change(transition: (known: Known) => Known, signal: AbortSignal): Promise<Known> {
    for (;;) {
      signal.throwIfAborted()
      const lock = await this.lock()
      if (lock) {
        try {
          const before = await this.read()
          const after = transition(before)
          if (JSON.stringify(after) !== JSON.stringify(before)) await this.write(after)
          return after
        } finally {
          lock.release()
        }
      }
      await new Promise(resolve => setTimeout(resolve, LOCK_POLL_MS))
    }
  }

  program(version: string): string {
    return this.#layout.program(this.#of(version))
  }

  /** An empty folder for one version. What an earlier attempt left there is gone. */
  async prepare(version: string): Promise<string> {
    const folder = this.#of(version)
    if (existsSync(folder)) await remove(folder)
    await mkdir(folder, { recursive: true, mode: 0o700 })
    return folder
  }

  /** Bytes this member can still save beside the versions. */
  async free(): Promise<number> {
    const { bavail, frsize } = await statfs(this.#folder)
    return bavail * frsize
  }

  /** Nothing of a version that wasn't prepared to the end runs, so nothing has to be ended first. */
  async discard(version: string): Promise<void> {
    await removeFiles(this.#of(version))
  }

  /** Called by a version once its window and, if it is turned on, its helper work. */
  async prove(version: string): Promise<void> {
    await writeFile(join(this.#of(version), PROVEN), "")
  }

  async isProven(version: string): Promise<boolean> {
    return stat(join(this.#of(version), PROVEN)).then(() => true, (error: unknown) => {
      if (isMissing(error)) return false
      throw error
    })
  }

  /** Ends the app and the helper of one version, even a helper that answers nobody. */
  async end(version: string): Promise<void> {
    await endProgramsIn(this.#of(version))
  }

  /** Ends the helper whichever version it comes from, even one that answers nobody. */
  async endHelpers(): Promise<void> {
    await endHelpersIn(dirname(this.#installed), this.#folder)
  }

  async tidy({ active, next, trial }: Known): Promise<void> {
    const entries = await readdir(this.#folder, { withFileTypes: true })
    const left = entries
      .filter(entry => entry.isDirectory() && ![active, next, trial].includes(entry.name))
      .map(({ name }) => this.#of(name))
      // Never the program that is asking, even when the record was lost.
      .filter(folder => !process.execPath.startsWith(`${folder}${sep}`))
    if (left.length > 0) await remove(...left)
  }

  #of(version: string): string {
    return join(this.#folder, version)
  }
}

/** Windows can't remove the files of a program that still runs. */
async function remove(...folders: string[]): Promise<void> {
  await endProgramsIn(...folders)
  for (const folder of folders) await removeFiles(folder)
}

async function removeFiles(folder: string): Promise<void> {
  await originalFs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}
