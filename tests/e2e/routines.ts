import { expect, type Page } from "@playwright/test"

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
