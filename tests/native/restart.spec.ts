import { readdir, readFile, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { expect, test, type Page } from "@playwright/test"
import { PRODUCTS } from "@workbench/products"

import { answerFromBrowser } from "../e2e/access.ts"
import { turnOn } from "../e2e/routines.ts"
import { hasKeyring, leave, recordBrowser, row, screen } from "../e2e/workbench.ts"
import { Computer } from "../fixtures/computer.ts"
import { ProductRealm } from "../fixtures/product-realm.ts"
import { CLAUDE_VERSION, CODEX_VERSION } from "../fixtures/publishers.ts"
import { ReleaseHost } from "../fixtures/release-host.ts"
import { Startup } from "../fixtures/startup.ts"
import { appLog, connectTo, inUse, notice, openProgram, programOf, versionsOf, type Opened } from "./opened.ts"
import { endPrograms, install, openInstalled, removeSilently } from "./windows.ts"

const windows = process.platform === "win32"
const PROJECT = "11111111-1111-4111-8111-111111111111"
const [SEGMENT, OLD] = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"]
const shot = (name: string) => `artifacts/screens/${windows ? "win" : "linux"}-restart-${name}.png`

test.skip(process.platform === "darwin", "Needs a Mac")
test.skip(!hasKeyring, "An agent gets no access without a keyring")

let computer: Computer
let startup: Startup
let host: ReleaseHost
let mentat: ProductRealm
const open: Opened[] = []

test.beforeEach(async () => {
  computer = await Computer.create("Ștefan")
  startup = new Startup(computer)
  host = await ReleaseHost.start()
  mentat = new ProductRealm("mentat")
  mentat.member = "member"
  mentat.projects = [{ id: PROJECT, name: "Workbench", records: [] }]
  mentat.records.set(OLD, { title: "Old", code: "CS-02", revision: 12 })
  mentat.records.set(SEGMENT, { title: "Solo developers" })
  host.products = [mentat]
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  if (windows) await install(computer)
})
test.afterEach(async () => {
  const { status, expectedStatus } = test.info()
  if (status !== expectedStatus) console.log(await readFile(appLog(), "utf8").catch(() => "No log"))
  const steps = [
    ...open.splice(0).map(one => () => one.leave()),
    () => startup.clear(),
    ...windows ? [() => endPrograms(computer), () => removeSilently(computer)] : [],
    () => host.stop(),
    () => computer.dispose(),
  ]
  const failures: unknown[] = []
  for (const step of steps) await step().catch((error: unknown) => failures.push(error))
  if (failures.length > 0) throw new AggregateError(failures, "Cleaning up failed")
})

test("#31 #37 a restart for an update names a waiting delete and an agent's start, deletes nothing, and the new version can ask again", async () => {
  await connectMentat()
  host.publish("0.2.0")
  const first = await openWorkbench()
  await first.window.getByRole("button", { name: "Settings" }).click()
  await first.window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(first.window, "Claude Code terminal")).toContainText("> ")
  const ask = (tool: string, request: object) => computer.ask("claude", tool, { request })
  const remove = () => ask("mentat_delete_entry", { projectId: PROJECT, entryId: OLD, canvasVersion: 12 })
  expect((await ask("mentat_update_entry", { projectId: PROJECT, entryId: SEGMENT, title: "Solo" })).isError).toBeFalsy()
  // The restart ends the agent, so nobody hears an answer to this one.
  void remove().catch(() => undefined)
  const question = first.window.locator(".approval")
  await expect(question.getByRole("heading")).toHaveText("Delete “Old”?")
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })

  const restart = notice(first.window).getByRole("button", { name: "Restart" })
  const effects = first.window.locator(".restart")
  await restart.click()
  await expect(effects).toContainText("Restarting ends the Claude Code session")
  await expect(effects).toContainText("The console’s list of one change goes away. The change stays saved.")
  await expect(effects).toContainText("The question about deleting CS-02 goes away, and nothing is deleted.")
  await first.window.screenshot({ path: shot("names-delete") })
  await effects.getByRole("button", { name: "Not now" }).click()
  await expect(question.getByRole("heading")).toHaveText("Delete “Old”?")

  // Another agent that is still checked would take the session's place.
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, holds: true })
  await first.window.getByRole("button", { name: "Choose agent" }).click()
  await first.window.getByRole("button", { name: "Codex", exact: true }).click()
  // The waiting question has the status line's words, so only Cancel tells about the start.
  await expect(first.window.locator(".status").getByRole("button", { name: "Cancel" })).toBeVisible()
  await restart.click()
  await expect(effects).toContainText("The start of Codex is cancelled.")
  await first.window.screenshot({ path: shot("names-start") })
  await effects.getByRole("button", { name: "Restart now" }).click()
  await expect.poll(() => first.browser.isConnected(), { timeout: 60_000 }).toBe(false)

  const second = await connectTo("Claude Code isn’t running", first.port)
  open.push(second)
  await inUse(versionsOf(computer), "0.2.0")
  await expect(second.window.locator(".approval")).toHaveCount(0)
  await expect(second.window.getByRole("list", { name: "Changes" })).toHaveCount(0)
  expect(deletes()).toBe(0)
  expect(mentat.records.get(OLD)).toBeDefined()
  expect(mentat.records.get(SEGMENT)?.title).toBe("Solo")

  // Nothing was approved by the restart. The same wish needs an answer of its own, with the access from before.
  await second.window.getByRole("button", { name: "Start session" }).click()
  await expect(screen(second.window, "Claude Code terminal")).toContainText("> ")
  const again = remove()
  const asked = second.window.locator(".approval")
  await expect(asked.getByRole("heading")).toHaveText("Delete “Old”?")
  await second.window.screenshot({ path: shot("asks-again") })
  expect(deletes()).toBe(0)
  await asked.getByRole("button", { name: "Delete", exact: true }).click()
  expect((await again).isError).toBeFalsy()
  await expect(asked.getByRole("heading")).toHaveText("Deleted")
  expect([deletes(), mentat.records.get(OLD)]).toEqual([1, undefined])
  await second.leave()

  await expectNoProductOnTrial()
  // Nothing but the products and the release host ever heard of this computer.
  const known = ["https://release.test", ...PRODUCTS.flatMap(({ origin, identity, membership, agentAccess }) =>
    [origin, identity.origin, new URL(membership).origin, ...agentAccess ? [new URL(agentAccess.endpoint).origin] : []])]
  expect(reached().map(({ address }) => new URL(address).origin).filter(origin => !known.includes(origin))).toEqual([])
  expect(await readable(computer.data, join(versionsOf(computer), "bundles.json"), appLog())).toEqual([])
})

test("#37 a version on trial reaches no product, not even to check an access that is already there", async () => {
  await connectMentat()
  host.publish("0.2.0")
  const first = await openWorkbench()
  // With a helper to start, the trial takes long enough for the checks to overtake it.
  await turnOn(first.window)
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  await first.leave()
  // Setup starts over, so the hidden window of the new version shows the checklist and checks every row at once.
  const settings = await computer.settings() as object
  await writeFile(join(computer.data, "settings.json"), JSON.stringify({ ...settings, setup: "new" }))
  const second = await openWorkbench()
  await inUse(versionsOf(computer), "0.2.0")
  await expect(second.window.getByRole("heading", { name: "Set up your workspace" })).toBeVisible()
  // The check went on as soon as the version was proven.
  await expect.poll(() => host.asked.some(({ version, address }) => version === "0.2.0" && address.endsWith("/protocol/openid-connect/token"))).toBe(true)
  await expectNoProductOnTrial()
})

/** Every request of the new version to a product came after it had shown that it works. */
async function expectNoProductOnTrial(): Promise<void> {
  const { mtimeMs } = await stat(join(versionsOf(computer), "0.2.0", "proven"))
  const asked = reached().filter(({ version, address }) => version === "0.2.0" && !address.startsWith("https://release.test/"))
  expect(asked.length).toBeGreaterThan(0)
  // The clock of the disk may be a few milliseconds behind.
  expect(asked.filter(({ at }) => at < mtimeMs - 50)).toEqual([])
}

/** Chromium fetches the dictionary for the spell checker of a product site from Google by itself. Everything else is a request of Workbench or a site. */
const reached = () => host.asked.filter(({ address }) => !address.startsWith("https://redirector.gvt1.com/edgedl/chrome/dict/"))

const deletes = () => mentat.calls.filter(({ tool }) => tool === "delete_entry").length

/** Gives Claude Code its access to Mentat. Nothing may open in the browser of whoever runs the tests, so the page's address is only written down. */
async function connectMentat(): Promise<void> {
  const connect = async (window: Page, opened: () => Promise<string[]>) => {
    await window.getByRole("radio", { name: "Claude Code" }).click()
    await window.getByRole("button", { name: "Set up later" }).click()
    await window.getByRole("button", { name: "Sign in to Mentat" }).click()
    await expect(window.getByRole("button", { name: "Mentat", exact: true })).toHaveAttribute("aria-pressed", "true")
    await window.getByRole("button", { name: "Settings" }).click()
    await row(window, "mentat").getByRole("button", { name: "Connect" }).click()
    await expect.poll(async () => (await opened()).length).toBe(1)
    await answerFromBrowser((await opened())[0] ?? "")
    await expect(row(window, "mentat")).toContainText(/Ready.*Test/)
  }
  if (windows) {
    const { app, window } = await openInstalled(computer, host.switches)
    await connect(window, await recordBrowser(app))
    await leave(app)
    return
  }
  // Playwright keeps every program it starts away from the keyring, so this one starts like any other.
  const pages = join(computer.temp, "pages")
  await writeFile(join(computer.env["PATH"]?.split(":")[0] ?? "", "xdg-open"), `#!/bin/sh\necho "$1" >> "${pages}"\n`, { mode: 0o755 })
  const { window, leave: close } = await openWorkbench()
  await connect(window, async () => (await readFile(pages, "utf8").catch(() => "")).split("\n").filter(Boolean))
  await close()
}

/** Files that hold a token of the agent's access, of its renewal or of the member's site, as the fake product writes them. */
async function readable(...places: readonly string[]): Promise<string[]> {
  const files = await Promise.all(places.map(async place => (await stat(place)).isFile()
    ? [place]
    : (await readdir(place, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(({ parentPath, name }) => join(parentPath, name))))
  const found: string[] = []
  for (const file of files.flat()) if (/refresh-\d|\.signature|\.site-token/.test(await readFile(file, "latin1"))) found.push(file)
  return found
}

async function openWorkbench(): Promise<Opened> {
  const opened = await openProgram(programOf(computer), [`--user-data-dir=${computer.data}`, ...host.switches], computer.env)
  open.push(opened)
  return opened
}
