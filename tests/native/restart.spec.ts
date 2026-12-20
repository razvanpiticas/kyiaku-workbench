import { readdir, readFile, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { expect, test, type Page } from "@playwright/test"
import { PRODUCTS } from "@workbench/products"

import { turnOn } from "../e2e/routines.ts"
import { screen } from "../e2e/workbench.ts"
import { Computer } from "../fixtures/computer.ts"
import { ProductRealm } from "../fixtures/product-realm.ts"
import { CLAUDE_VERSION, CODEX_VERSION } from "../fixtures/publishers.ts"
import { ReleaseHost } from "../fixtures/release-host.ts"
import { Startup } from "../fixtures/startup.ts"
import { appLog, connectTo, inUse, notice, openProgram, programOf, versionsOf, type Opened } from "./opened.ts"
import { endPrograms, install, removeSilently } from "./windows.ts"

const windows = process.platform === "win32"
const PROJECT = "11111111-1111-4111-8111-111111111111"
const SEGMENT = "22222222-2222-4222-8222-222222222222"
const shot = (name: string) => `artifacts/screens/${windows ? "win" : "linux"}-restart-${name}.png`

test.skip(process.platform === "darwin", "Needs a Mac")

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

test("#37 a restart for an update names the session, its changes and an agent's start, and the agent keeps its access in the new version", async () => {
  await connectMentat()
  host.publish("0.2.0")
  const first = await openWorkbench()
  await first.window.getByRole("button", { name: "Settings" }).click()
  await first.window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(first.window, "Claude Code terminal")).toContainText("> ")
  const ask = (tool: string, request: object) => computer.ask("claude", tool, { request })
  const rename = (title: string) => ask("mentat_update_entry", { projectId: PROJECT, entryId: SEGMENT, title })
  expect((await rename("Solo")).isError).toBeFalsy()
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })

  const restart = notice(first.window).getByRole("button", { name: "Restart" })
  const effects = first.window.locator(".restart")
  await restart.click()
  await expect(effects).toContainText("Restarting ends the Claude Code session")
  await expect(effects).toContainText("The console’s list of one change goes away. The change stays saved.")
  await first.window.screenshot({ path: shot("names-session") })
  await effects.getByRole("button", { name: "Not now" }).click()
  await expect(effects).toHaveCount(0)

  // Another agent that is still checked would take the session's place.
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, holds: true })
  await first.window.getByRole("button", { name: "Choose agent" }).click()
  await first.window.getByRole("button", { name: "Codex", exact: true }).click()
  await expect(first.window.locator(".status").getByRole("button", { name: "Cancel" })).toBeVisible()
  await restart.click()
  await expect(effects).toContainText("The start of Codex is cancelled.")
  await first.window.screenshot({ path: shot("names-start") })
  await effects.getByRole("button", { name: "Restart now" }).click()
  await expect.poll(() => first.browser.isConnected(), { timeout: 60_000 }).toBe(false)

  const second = await connectTo("Claude Code isn’t running", first.port)
  open.push(second)
  await inUse(versionsOf(computer), "0.2.0")
  await expect(second.window.getByRole("list", { name: "Changes" })).toHaveCount(0)
  expect(mentat.records.get(SEGMENT)?.title).toBe("Solo")

  await second.window.getByRole("button", { name: "Start session" }).click()
  await expect(screen(second.window, "Claude Code terminal")).toContainText("> ")
  expect((await rename("Solo again")).isError).toBeFalsy()
  expect(mentat.records.get(SEGMENT)?.title).toBe("Solo again")
  await second.leave()

  await expectNoProductOnTrial()
  // Nothing but the products and the release host ever heard of this computer.
  const known = ["https://release.test", ...PRODUCTS.flatMap(({ origin, identity, membership, toolServer }) =>
    [origin, identity.origin, new URL(membership).origin, new URL(toolServer).origin])]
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
  await expect.poll(() => host.asked.some(({ version, address }) => version === "0.2.0" && address === mentat.product.session)).toBe(true)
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

/** Signs the member in to Mentat and leaves Workbench with that. */
async function connectMentat(): Promise<void> {
  const connect = async (window: Page) => {
    await window.getByRole("radio", { name: "Claude Code" }).click()
    await window.getByRole("button", { name: "Set up later" }).click()
    const tab = window.getByRole("button", { name: "Mentat", exact: true })
    await tab.click()
    // The public page has put the sign-in of the fake site into the browser by now, and the next one belongs to the member.
    await expect(window.getByRole("button", { name: "Reload website" })).toBeEnabled()
    await window.getByRole("button", { name: "Settings" }).click()
    await window.getByRole("button", { name: /^(Sign in to|Open) Mentat$/ }).click()
    await expect(tab).not.toHaveClass("out")
  }
  const { window, leave: close } = await openWorkbench()
  await connect(window)
  await close()
}

/** Files that hold a token of the member's site, as the fake product writes them. */
async function readable(...places: readonly string[]): Promise<string[]> {
  const files = await Promise.all(places.map(async place => (await stat(place)).isFile()
    ? [place]
    : (await readdir(place, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(({ parentPath, name }) => join(parentPath, name))))
  const found: string[] = []
  for (const file of files.flat()) if (/header\.\w+\.signature/.test(await readFile(file, "latin1"))) found.push(file)
  return found
}

async function openWorkbench(): Promise<Opened> {
  const opened = await openProgram(programOf(computer), [`--user-data-dir=${computer.data}`, ...host.switches], computer.env)
  open.push(opened)
  return opened
}
