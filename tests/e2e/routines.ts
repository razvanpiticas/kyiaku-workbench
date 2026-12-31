import { existsSync } from "node:fs"
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { delimiter, dirname, join } from "node:path"

import { expect, type Page } from "@playwright/test"
import type { ProductDescriptor } from "@workbench/products"

import type { Computer } from "../fixtures/computer.ts"
import type { FakeRoutine } from "../fixtures/product-runner.ts"
import { Startup } from "../fixtures/startup.ts"
import { test as base, type Products } from "./workbench.ts"

/** Entries and helpers of a test are real. They carry its own data folder in their name and go when it ends. */
export const test = base.extend<{ startup: Startup }>({
  startup: [async ({ computer }, use) => {
    const startup = new Startup(computer)
    await use(startup)
    await startup.clear()
  }, { auto: true }],
})

export const LINKER: FakeRoutine = { project: "Shop", name: "Nightly linker", schedule: "0 1 * * *", timeZone: "Europe/Bucharest", isEnabled: false, agentName: "Producer" }
export const LINKER_LABEL = "Mentat · Shop · Nightly linker"

/** When the linker is due, by the product's clock. */
export const ONE_O_CLOCK = Date.parse("2026-12-22T23:00:00Z")

/** Lets the product's clock reach `time` so many seconds from now, and go on. */
export function reach({ mentat: { runner } }: Products, time: number, seconds: number): void {
  const offset = time - Date.now() - seconds * 1000
  runner.now = () => new Date(Date.now() + offset)
}

/** A moment as this computer's clock shows it. */
export const shown = (at: string | Date) => new Date(at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })
export const rowOf = (window: Page, label: string) => routineList(window).getByRole("listitem", { name: label })
export const tickOf = (window: Page, label: string) => window.getByRole("checkbox", { name: `Run ${label} automatically on this computer` })
export const panelOf = (window: Page, name: string) => window.getByRole("region", { name: `Run ${name} on this computer?` })

/**
 * The entry that a product's plugin has for a routine on the test's own computer. On Windows Workbench finds it by its script,
 * which lies in the member's own folder, and asks the real Task Scheduler, which has no task of a made-up routine. Elsewhere
 * the member has a crontab of their own.
 */
export class PluginEntry {
  readonly #file: string
  readonly #line: string

  constructor(computer: Computer, { pluginEntry: { marker, folder } }: ProductDescriptor, routine: string) {
    this.#line = `0 1 * * * claude -p 'Run it.' # ${marker}:${routine}`
    this.#file = process.platform === "win32" ? join(computer.env["LOCALAPPDATA"] ?? "", folder, "schedule", `${routine}.cmd`) : join(computer.env["PATH"]?.split(delimiter)[0] ?? "", "crontab.held")
  }

  async isThere(): Promise<boolean> {
    return process.platform === "win32" ? existsSync(this.#file) : (await readFile(this.#file, "utf8")).includes(this.#line)
  }

  /** `stays` keeps it from being removed. */
  async add({ stays }: { readonly stays: boolean }): Promise<void> {
    await rm(this.#file, { recursive: true, force: true })
    await mkdir(stays && process.platform === "win32" ? join(this.#file, "stays") : dirname(this.#file), { recursive: true })
    if (process.platform === "win32") return stays ? undefined : writeFile(this.#file, "@exit /b 0\r\n")
    await writeFile(this.#file, `${this.#line}\n`)
    const program = join(dirname(this.#file), "crontab")
    await writeFile(program, `#!/bin/sh\n[ "$1" = -l ] && exec cat "${this.#file}"\n${stays ? "exit 1" : `exec cat > "${this.#file}"`}\n`)
    await chmod(program, 0o755)
  }
}

export const CHECK_IN = /Last check-in.*\d{1,2}:\d{2}/

export function helper(window: Page) {
  return window.getByRole("region", { name: "Helper on this computer" })
}

/** The products' routines on the page. */
export function routineList(window: Page) {
  return window.getByRole("region", { name: "Routines", exact: true })
}

/** Shows a product's routines. Only one product's are on screen at a time. */
export async function openProduct(window: Page, label: string): Promise<void> {
  const tab = productTab(window, label)
  await tab.click()
  await expect(tab).toHaveAttribute("aria-selected", "true")
}

/** Its name says as well what goes on there. */
export const productTab = (window: Page, label: string) => routineList(window).getByRole("tab", { name: label })

/** Goes to Routines from wherever Workbench opened. */
export async function openRoutines(window: Page): Promise<void> {
  const later = window.getByRole("button", { name: "Set up later" })
  const routines = window.getByRole("button", { name: "Routines", exact: true })
  await later.or(routines).waitFor()
  if (await later.isVisible()) await later.click()
  await routines.click()
  await expect(window.getByRole("heading", { name: "Background routines" })).toBeVisible()
}

export async function consent(window: Page): Promise<void> {
  const question = window.getByRole("region", { name: "Start at login and stay available after Workbench closes?" })
  await expect(question).toBeFocused()
  await question.getByRole("button", { name: "Enable" }).click()
}

export async function turnOn(window: Page): Promise<void> {
  await openRoutines(window)
  await helper(window).getByRole("button", { name: "Enable" }).click()
  await consent(window)
  await expect(helper(window)).toContainText(/Enabled.*Available/, { timeout: 30_000 })
}
