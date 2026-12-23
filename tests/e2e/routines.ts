import { expect, type Page } from "@playwright/test"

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

export const CHECK_IN = /Last check-in.*\d{1,2}:\d{2}/

export function helper(window: Page) {
  return window.getByRole("region", { name: "Helper on this computer" })
}

/** The products' routines on the page. */
export function routineList(window: Page) {
  return window.getByRole("region", { name: "Routines", exact: true })
}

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
