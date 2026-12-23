import { rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

import type { PluginEntryNames } from "@workbench/products"

import type { PluginEntries } from "../../application/old-entries.ts"
import { PlainError } from "../safe-cause.ts"
import { exists, system, windowsProgram } from "../system-programs.ts"

interface ProductWithPlugin {
  readonly id: string
  readonly pluginEntry: PluginEntryNames
}

/** Finds and removes what the products' plugins added to this computer's own scheduler. It touches nothing else there. */
export function createSchedulerEntries(products: readonly ProductWithPlugin[]): PluginEntries {
  const names = (product: string) => {
    const found = products.find(({ id }) => id === product)
    if (!found) throw new Error(`Unknown product ${product}`)
    return found.pluginEntry
  }
  return process.platform === "win32" ? new TaskSchedulerEntries(names) : new CrontabEntries(names)
}

type NamesOf = (product: string) => PluginEntryNames

/**
 * The plugin adds one task for each time of day, `Mentat <routine>`, `Mentat <routine> 2` and so on, which all run one
 * script. Without the script none of them starts anything, so it says whether there is an entry, and goes last.
 */
class TaskSchedulerEntries implements PluginEntries {
  readonly #names: NamesOf

  constructor(names: NamesOf) {
    this.#names = names
  }

  isThere(product: string, routine: string): Promise<boolean> {
    return exists(this.#script(product, routine))
  }

  async remove(product: string, routine: string): Promise<string | undefined> {
    const own = `${this.#names(product).task} ${routine}`
    // Without headings, because Windows writes those in the member's language.
    const listed = await system(windowsProgram("schtasks.exe"), ["/Query", "/FO", "CSV", "/NH"])
    if (listed.code !== 0) return "Task Scheduler didn't say what it holds"
    // Windows lists a task once for each of its times.
    const tasks = new Set([...listed.stdout.matchAll(/^"\\([^"]+)"/gm)].flatMap(([, name]) => name === own || name?.startsWith(`${own} `) ? [name] : []))
    for (const task of tasks) {
      const { code } = await system(windowsProgram("schtasks.exe"), ["/Delete", "/TN", task, "/F"])
      if (code !== 0) return "Task Scheduler refused it"
    }
    await rm(this.#script(product, routine), { force: true })
    return undefined
  }

  #script(product: string, routine: string): string {
    return join(process.env["LOCALAPPDATA"] ?? homedir(), this.#names(product).folder, "schedule", `${routine}.cmd`)
  }
}

/** The plugin adds one line, which ends with its marker and the routine. Every other line is the member's own and stays. */
class CrontabEntries implements PluginEntries {
  readonly #names: NamesOf

  constructor(names: NamesOf) {
    this.#names = names
  }

  async isThere(product: string, routine: string): Promise<boolean> {
    return (await read()).some(this.#isOf(product, routine))
  }

  async remove(product: string, routine: string): Promise<string | undefined> {
    const isOwn = this.#isOf(product, routine)
    const others = (await read()).filter(line => !isOwn(line))
    const { code } = await system(CRONTAB, ["-"], { input: others.map(line => `${line}\n`).join("") })
    return code === 0 ? undefined : "the crontab couldn't be written"
  }

  #isOf(product: string, routine: string): (line: string) => boolean {
    const mark = `${this.#names(product).marker}:${routine}`
    return line => /\s#\s*(\S+)\s*$/.exec(line)?.[1] === mark
  }
}

const CRONTAB = "crontab"

/** Only a crontab that isn't there yet is an empty one. After any other failure nothing may be written over it. */
async function read(): Promise<readonly string[]> {
  let listed
  try {
    listed = await system(CRONTAB, ["-l"], { env: { LC_ALL: "C" } })
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return []
    throw error
  }
  // What isn't readable text would be written back as something else.
  if (listed.code === 0 && !listed.stdout.includes("\ufffd")) return listed.stdout.replace(/\n$/, "").split("\n")
  if (listed.code === 1 && listed.stderr.includes("no crontab for")) return []
  throw new PlainError("the crontab couldn't be read")
}
