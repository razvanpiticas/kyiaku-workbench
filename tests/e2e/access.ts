import type { Page } from "@playwright/test"

import { expect } from "./workbench.ts"

export async function openSettings(window: Page): Promise<void> {
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(window.getByRole("heading", { name: "Agents and tools" })).toBeVisible()
}

/** Plays the member's browser: the realm sends it back to the address in the page that Workbench opened. */
export async function answerFromBrowser(page: string, answer: Readonly<Record<string, string>> = { code: "code" }): Promise<number> {
  const request = new URL(page).searchParams
  const callback = new URL(request.get("redirect_uri") ?? "")
  const issuer = page.slice(0, page.indexOf("/protocol/"))
  callback.search = new URLSearchParams({ state: request.get("state") ?? "", iss: issuer, ...answer }).toString()
  return (await fetch(callback)).status
}
