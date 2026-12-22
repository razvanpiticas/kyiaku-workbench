import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import { expect, test, type Page } from "@playwright/test"
import { BACKGROUND_SWITCH, INSTALLED_SWITCH } from "@workbench/contracts"
import { currentChannel } from "@workbench/packaging/channel"
import { currentLayout } from "@workbench/packaging/install"

import { endProgramsIn } from "../../apps/desktop/src/infrastructure/running-programs.ts"
import { HelperFolder } from "../../apps/helper/src/infrastructure/helper-folder.ts"
import { takeLock } from "../../apps/helper/src/infrastructure/lock.ts"
import { helper, openRoutines, turnOn } from "../e2e/routines.ts"
import { openTab, row, screen } from "../e2e/workbench.ts"
import { Computer } from "../fixtures/computer.ts"
import { CLAUDE_VERSION } from "../fixtures/publishers.ts"
import { ReleaseHost } from "../fixtures/release-host.ts"
import { Startup } from "../fixtures/startup.ts"
import { planWake, WAKE_MS } from "./background.ts"
import { appLog, connectTo, inUse, notice, openProgram, programOf, said, versionsOf, type Opened } from "./opened.ts"
import { endPrograms, install, installedFolder, place, programsDuring, removeSilently } from "./windows.ts"

const windows = process.platform === "win32"
/** Faster than anybody clicks, so that one of them falls into every moment of the handover. */
const CLICK_MS = 40
const CLICKS = 40
/**
 * Windows can hold the file of a program that just ended. Workbench lists and ends what runs for up to 25 seconds and
 * then tries to remove a held file for about 20 more.
 */
const REMOVAL_MS = 45_000
const shot = (name: string) => join(resolve("artifacts/screens"), `${windows ? "win" : "linux"}-update-${name}.png`)

test.skip(process.platform === "darwin", "Needs a Mac")

let computer: Computer
let startup: Startup
let host: ReleaseHost
let program: string
const open: Opened[] = []

test.beforeEach(async () => {
  await mkdir(resolve("artifacts/screens"), { recursive: true })
  // Outside of the code page most Windows computers have.
  computer = await Computer.create("Ștefan")
  startup = new Startup(computer)
  host = await ReleaseHost.start()
  if (windows) await place(computer)
  program = programOf(computer)
})
test.afterEach(async () => {
  const { status, expectedStatus } = test.info()
  if (status !== expectedStatus) console.log(await evidence())
  // Every step runs, whatever the one before did. Windows would install the next test's program over a leftover.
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

test("#37 a restart after the download runs the new app and its helper with everything kept", async () => {
  host.publish("0.2.0")
  const first = await openWorkbench()
  const codex = first.window.getByRole("radio", { name: "Codex" })
  await codex.click()
  await expect(codex).toBeChecked()
  await turnOn(first.window)
  expect(await startup.helperPrograms()).toEqual([program])
  await signInToMentat(first, "Signed in")
  await first.window.getByRole("button", { name: "Settings" }).click()
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  await expect(row(first.window, "workbench")).toContainText("0.1.0 · 0.2.0 nextReady to installRestart")
  await first.window.screenshot({ path: shot("ready") })
  // Downloading changed nothing that runs.
  expect(await startup.helperPrograms()).toEqual([program])
  const before = await computer.settings()
  expect(before).toMatchObject({ enabled: true, setup: "deferred", selected: { agent: "codex" } })
  const entries = await startup.entries()
  const profile = join(computer.home, ".codex", "config.toml")
  await writeFile(profile, "model = \"kept\"\n")
  await first.leave()

  const second = await openWorkbench()
  await inUse(versionsFolder(), "0.2.0")
  await second.window.getByRole("button", { name: "Settings" }).click()
  await expect(row(second.window, "workbench")).toContainText("0.2.0Up to date", { timeout: 30_000 })
  await expect(row(second.window, "background-routines")).toContainText(/0\.2\.0.*Ready/)
  await expect(second.window.getByRole("radio", { name: "Codex" })).toBeChecked()
  await expect(notice(second.window)).toBeEmpty()
  await second.window.screenshot({ path: shot("updated") })
  expect(await computer.settings()).toEqual(before)
  expect(await readFile(profile, "utf8")).toBe("model = \"kept\"\n")
  await signInToMentat(second, "Welcome back")

  // One entry, one helper, and it is the new one.
  expect(await startup.entries()).toEqual(entries)
  expect(await startup.helperPrograms()).toEqual([versionProgram("0.2.0")])
  expect(await versions()).toEqual(["0.2.0"])
  await openRoutines(second.window)
  await expect(helper(second.window)).toContainText(/Enabled.*Available/)
  await second.window.screenshot({ path: shot("routines") })
  await second.leave()

  // The next sign-in starts the new helper through the unchanged entry, and a start opens the new app at once.
  await startup.signOut()
  await expect.poll(() => startup.helpers()).toEqual([])
  await startup.signIn()
  await expect.poll(() => startup.helperPrograms(), { timeout: 20_000 }).toEqual([versionProgram("0.2.0")])
  const third = await openWorkbench()
  await third.window.getByRole("button", { name: "Settings" }).click()
  await expect(row(third.window, "workbench")).toContainText("0.2.0Up to date")
  expect(await startup.helperPrograms()).toEqual([versionProgram("0.2.0")])
  expect(host.downloads).toBe(1)
})

test("#37 a restart names the session and the agent's own update it meets, and the update survives it", async () => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, updates: "held" })
  host.publish("0.2.0")
  const first = await openWorkbench()
  await first.window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(first.window, "Claude Code terminal")).toContainText("> ")
  await expect.poll(() => computer.has("claude")).toBe(false)
  const session = await computer.session("claude")
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })

  const restart = notice(first.window).getByRole("button", { name: "Restart" })
  const question = first.window.locator(".restart")
  await restart.click()
  await expect(question).toContainText("Restarting ends Claude Code in Workbench and whatever it is doing.")
  await expect(question).toContainText("Claude Code is updating itself.")
  await first.window.screenshot({ path: shot("restart-asks") })
  await question.getByRole("button", { name: "Not now" }).click()
  await expect(question).toBeHidden()
  expect(isRunning(session)).toBe(true)
  expect(await record()).toEqual({ schema: 1, next: "0.2.0" })

  await restart.click()
  await question.getByRole("button", { name: "Restart now" }).click()
  await expect.poll(() => isRunning(session), { timeout: 60_000 }).toBe(false)
  await inUse(versionsFolder(), "0.2.0")
  // Nobody ended the update halfway.
  expect(computer.has("claude")).toBe(false)
  await computer.release("claude")
  await expect.poll(() => computer.has("claude")).toBe(true)
  // On Windows the update inherited the debugging port of the window that started it, so the new window has none.
  await endProgramsIn(versionsFolder())
  const second = await openWorkbench()
  await openTab(second.window, "Claude Code")
  await expect(screen(second.window, "Claude Code terminal")).toContainText("Claude Code 2.2.0")
  expect(host.downloads).toBe(1)
})

test("#37 an old helper that hangs gives way to the new version", async () => {
  host.publish("0.2.0")
  const first = await openWorkbench()
  await turnOn(first.window)
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  const before = await computer.settings()
  await first.leave()
  await startup.freeze()

  const second = await openWorkbench()
  await inUse(versionsFolder(), "0.2.0")
  expect(await startup.helperPrograms()).toEqual([versionProgram("0.2.0")])
  expect(await computer.settings()).toEqual(before)
  await second.window.getByRole("button", { name: "Settings" }).click()
  await expect(row(second.window, "workbench")).toContainText("0.2.0Up to date", { timeout: 30_000 })
})

test("#38 a version that couldn't be tried keeps waiting instead of counting as broken", async () => {
  host.publish("0.2.0")
  const first = await openWorkbench()
  await turnOn(first.window)
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  await first.leave()
  // Something that is none of Workbench's programs holds the helper's place.
  await startup.signOut()
  const lock = takeLock(new HelperFolder(computer.data).lockFile)
  expect(lock).toBeDefined()
  try {
    const second = await openWorkbench()
    await expect(notice(second.window)).toContainText("0.2.0 is ready", { timeout: 30_000 })
    expect(await record()).toEqual({ schema: 1, next: "0.2.0" })
    await second.leave()
  } finally {
    lock?.release()
  }
  await openWorkbench()
  await inUse(versionsFolder(), "0.2.0")
  expect(await startup.helperPrograms()).toEqual([versionProgram("0.2.0")])
})

test("#38 an interrupted download keeps the working pair and waits for Retry", async () => {
  host.publish("0.2.0", "cut")
  const first = await openWorkbench()
  await turnOn(first.window)
  await expect(notice(first.window)).toHaveText("Update failedRetry", { timeout: 60_000 })
  // The half that arrived doesn't wait for the next check to be removed.
  expect(await versions()).toEqual([])
  await first.leave()

  const second = await openWorkbench()
  await second.window.getByRole("button", { name: "Settings" }).click()
  await expect(notice(second.window)).toHaveText("Update failedRetry")
  await expect(row(second.window, "workbench")).toContainText("The download was interrupted.")
  await second.window.screenshot({ path: shot("interrupted") })
  await expectPreviousPair(second.window)
  expect(host.downloads).toBe(1)

  // Closing Workbench in the middle of the next attempt is no different.
  host.publish("0.2.0", "slow")
  await notice(second.window).getByRole("button", { name: "Retry" }).click()
  await second.window.getByRole("button", { name: "Settings" }).click()
  await expect(row(second.window, "workbench")).toContainText(/Downloading… \d+%/)
  await second.window.screenshot({ path: shot("downloading") })
  await second.leave()
  expect(await versions()).toEqual([])
  const third = await openWorkbench()
  await expect(notice(third.window)).toHaveText("Update failedRetry")
  await expectPreviousPair(third.window)

  host.publish("0.2.0")
  await notice(third.window).getByRole("button", { name: "Retry" }).click()
  await expect(notice(third.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
})

test("#38 a release that doesn't fit on the disk isn't downloaded, and the member reads why", async () => {
  host.publish("0.2.0", "huge")
  const first = await openWorkbench()
  await turnOn(first.window)
  await expect(notice(first.window)).toHaveText("Update failedRetry", { timeout: 60_000 })
  await first.window.getByRole("button", { name: "Settings" }).click()
  await expect(row(first.window, "workbench")).toContainText("There isn’t enough free disk space for the update.")
  await first.window.screenshot({ path: shot("no-space") })
  expect(await record()).toEqual({ schema: 1, failed: { version: "0.2.0", problem: "space" } })
  expect(await versions()).toEqual([])
  expect(host.downloads).toBe(0)
  await expectPreviousPair(first.window)

  // The member made room.
  host.publish("0.2.0")
  await notice(first.window).getByRole("button", { name: "Retry" }).click()
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
})

test("#38 a changed download and a foreign release are refused before anything from them runs", async () => {
  host.publish("0.2.0", "changed")
  const first = await openWorkbench()
  await turnOn(first.window)
  await expect(notice(first.window)).toHaveText("Update failedRetry", { timeout: 60_000 })
  await first.window.getByRole("button", { name: "Settings" }).click()
  await expect(row(first.window, "workbench")).toContainText("The download isn’t a verified Workbench release, so it wasn’t used.")
  await first.window.screenshot({ path: shot("unverified") })
  // Not even unpacked, and nothing of it is left.
  expect(await versions()).toEqual([])
  await first.leave()

  host.publish("0.2.0", "foreign")
  const second = await openWorkbench()
  await expect(notice(second.window)).toHaveText("Update failedRetry", { timeout: 30_000 })
  await expectPreviousPair(second.window)
  await notice(second.window).getByRole("button", { name: "Retry" }).click()
  await expect(notice(second.window)).toHaveText("Update failedRetry", { timeout: 30_000 })
  expect(host.downloads).toBe(1)
})

for (const [version, broken, name] of [
  ["0.3.0", "app ends at once", "app"],
  ["0.4.0", "helper ends at once", "helper"],
  ["0.5.0", "page shows nothing", "page"],
  ["0.6.0", "helper never answers", "silent-helper"],
] as const) {
  test(`#38 a release whose ${broken} gives way to the working pair`, async () => {
    host.publish(version)
    const first = await openWorkbench()
    await turnOn(first.window)
    await expect(notice(first.window)).toContainText(`${version} is ready`, { timeout: 120_000 })
    const before = await computer.settings()
    const entries = await startup.entries()

    // Restart closes this window, tries the new version and comes back.
    await notice(first.window).getByRole("button", { name: "Restart" }).click()
    await expect.poll(() => first.browser.isConnected(), { timeout: 30_000 }).toBe(false)
    const second = await connectTo("Update failed", first.port)
    open.push(second)
    await second.window.getByRole("button", { name: "Settings" }).click()
    await expect(notice(second.window)).toHaveText("Update failedRetry")
    await expect(row(second.window, "workbench")).toContainText(`${version} didn’t start, so 0.1.0 was kept.`)
    await expectPreviousPair(second.window)
    await second.window.getByRole("button", { name: "Settings" }).click()
    await second.window.screenshot({ path: shot(`broken-${name}`) })
    expect(await computer.settings()).toEqual(before)
    expect(await startup.entries()).toEqual(entries)
    await expect.poll(versions, { timeout: REMOVAL_MS }).toEqual([])
    await second.leave()

    // It isn't tried again by itself.
    const third = await openWorkbench()
    await expect(notice(third.window)).toHaveText("Update failedRetry")
    await expectPreviousPair(third.window)
    expect(host.downloads).toBe(1)

    // Nothing of it stands in the way of a release that works.
    host.publish("0.2.0")
    await notice(third.window).getByRole("button", { name: "Retry" }).click()
    await expect(notice(third.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  })
}

test("#38 Retry counts while the release list is still on its way", async () => {
  host.publish("0.2.0", "cut")
  const first = await openWorkbench()
  await expect(notice(first.window)).toHaveText("Update failedRetry", { timeout: 60_000 })
  await first.leave()
  host.publish("0.2.0")
  host.delayMs = 5000
  const second = await openWorkbench()
  await notice(second.window).getByRole("button", { name: "Retry" }).click()
  // The click shows at once, and then what came of it.
  await expect(notice(second.window)).toBeEmpty({ timeout: 2000 })
  await expect(notice(second.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  expect(host.downloads).toBe(2)
})

test("#37 a member who clicks again and again still gets the new version", async () => {
  host.publish("0.2.0")
  const first = await openWorkbench()
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  await first.leave()
  const waiting = JSON.stringify(await record())
  for (let round = 0; round < 4; round += 1) {
    await writeFile(recordFile(), waiting)
    await rm(join(versionsFolder(), "0.2.0", "proven"), { force: true })
    const starts: ChildProcess[] = []
    const began = Date.now()
    for (let click = 0; click < CLICKS; click += 1) {
      starts.push(spawn(program, programArguments(), { env: { ...computer.env }, detached: true, stdio: "ignore" }))
      await delay(Math.max(0, began + click * CLICK_MS - Date.now()))
    }
    // Every start ends once the new version has its window.
    await expect.poll(() => starts.map(({ exitCode }) => exitCode), { timeout: 100_000 }).toEqual(starts.map(() => 0))
    expect(await record()).toEqual({ schema: 1, active: "0.2.0" })
    await endProgramsIn(versionsFolder())
  }
  const last = await openWorkbench()
  await last.window.getByRole("button", { name: "Set up later" }).click()
  await last.window.getByRole("button", { name: "Settings" }).click()
  await expect(row(last.window, "workbench")).toContainText("0.2.0Up to date", { timeout: 30_000 })
})

test("#38 a computer that stopped in the middle of a trial starts the working pair", async () => {
  host.publish("0.2.0")
  const first = await openWorkbench()
  await turnOn(first.window)
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  const before = await computer.settings()
  await first.leave()
  // What a trial leaves on disk before the new version has proven itself.
  const settings = join(computer.data, "settings.json")
  await copyFile(settings, `${settings}.before-update`)
  await writeFile(settings, "{\"schema\":2}")
  await writeFile(recordFile(), JSON.stringify({ schema: 1, trial: "0.2.0" }))

  const second = await openWorkbench()
  await expect(notice(second.window)).toHaveText("Update failedRetry", { timeout: 30_000 })
  await expectPreviousPair(second.window)
  expect(await computer.settings()).toEqual(before)
  expect(existsSync(`${settings}.before-update`)).toBe(false)
})

test("#38 an updated version whose program is gone gives way to the installed one and is downloaded again", async () => {
  host.publish("0.2.0")
  const first = await openWorkbench()
  await turnOn(first.window)
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  await first.leave()
  const second = await openWorkbench()
  await inUse(versionsFolder(), "0.2.0")
  await second.leave()
  // Its helper would hold the file on Windows.
  await startup.signOut()
  await rm(versionProgram("0.2.0"), { maxRetries: 20, retryDelay: 200 })

  const third = await openWorkbench()
  await expect(notice(third.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  expect(host.downloads).toBe(2)
  expect(await record()).toEqual({ schema: 1, next: "0.2.0" })
  await expectPreviousPair(third.window)
})

test("the helper starts the updated version without its window, and none while another version is tried", async () => {
  host.publish("0.2.0")
  const first = await openWorkbench()
  await turnOn(first.window)
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })

  // A version that only waits is nothing for a start that nobody sees.
  await first.leave()
  const wakes = async () => {
    const wake = await planWake(computer, new Date())
    await expect.poll(() => existsSync(wake), { timeout: WAKE_MS }).toBe(false)
    await expect.poll(() => startup.background(), { timeout: WAKE_MS }).toEqual([])
  }
  const started = async () => {
    const helpers = await startup.helpers()
    const seen = await programsDuring("Workbench Test", wakes)
    expect(seen.filter(({ window }) => window)).toEqual([])
    expect(await startup.helpers()).toEqual(helpers)
    return [...new Set(seen.filter(({ pid }) => !helpers.includes(pid)).map(({ file }) => file))].sort()
  }
  if (windows) expect(await started()).toEqual([program])
  else await wakes()
  expect(await record()).toEqual({ schema: 1, next: "0.2.0" })

  const second = await openWorkbench()
  await inUse(versionsFolder(), "0.2.0")
  await second.leave()
  if (windows) expect(await started()).toEqual([program, versionProgram("0.2.0")].sort())
  else await wakes()

  // Whoever tries a version holds this lock, and that version needs the place of the one copy for itself.
  await startup.signOut()
  const lock = takeLock(join(versionsFolder(), "lock"))
  try {
    const wake = await planWake(computer, new Date())
    // The installed program gives way before it starts the version, and so does a version that it started a moment ago.
    for (const [file, ...own] of [[program], [versionProgram("0.2.0"), `${INSTALLED_SWITCH}=${program}`]] as const) {
      const [code] = await once(spawn(file, [BACKGROUND_SWITCH, ...programArguments(), ...own], { env: { ...computer.env }, stdio: "ignore" }), "exit") as [number]
      expect(code).toBe(0)
      expect(existsSync(wake)).toBe(true)
    }
  } finally {
    lock?.release()
  }
})

test("#39 removing an updated Workbench takes every version, its helper and its entry", async () => {
  test.skip(!windows, "The package's own removal runs in remove.linux.spec.ts")
  // Only the installer brings an uninstaller.
  await install(computer)
  host.publish("0.2.0")
  const first = await openWorkbench()
  await turnOn(first.window)
  await expect(notice(first.window)).toContainText("0.2.0 is ready", { timeout: 120_000 })
  await first.leave()
  const second = await openWorkbench()
  await inUse(versionsFolder(), "0.2.0")
  expect(await startup.helperPrograms()).toEqual([versionProgram("0.2.0")])
  await second.leave()
  const credentials = join(computer.home, ".claude", ".credentials.json")
  await writeFile(credentials, "{}")
  await computer.install("claude", { version: "2.1.352", signedIn: true })

  await removeSilently(computer)
  expect(await startup.helpers()).toEqual([])
  expect(await startup.entries()).toEqual([])
  expect(existsSync(installedFolder(computer))).toBe(false)
  expect(existsSync(credentials)).toBe(true)
  expect(await computer.settings()).toMatchObject({ schema: 1 })
})

/** The installed app and its helper still work, and the member's consent stands. */
async function expectPreviousPair(window: Page): Promise<void> {
  await openRoutines(window)
  await expect(helper(window)).toContainText(/Enabled.*Available/, { timeout: 30_000 })
  expect(await startup.helperPrograms()).toEqual([program])
  expect(await computer.settings()).toMatchObject({ enabled: true })
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(row(window, "workbench")).toContainText("0.1.0")
  await expect(row(window, "background-routines")).toContainText(/0\.1\.0.*Ready/)
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function versionsFolder(): string {
  return versionsOf(computer)
}

function recordFile(): string {
  return join(versionsFolder(), "bundles.json")
}

async function record(): Promise<unknown> {
  return JSON.parse(await readFile(recordFile(), "utf8"))
}

/** What a failure leaves to find its cause by: the record and its age, the versions, the helpers, the windows and the app's log. */
async function evidence(): Promise<string> {
  const facts = {
    record: () => readFile(recordFile(), "utf8"),
    "seconds since it changed": async () => Math.round((Date.now() - (await stat(recordFile())).mtimeMs) / 1000),
    versions: async () => Promise.all((await versions()).map(async version => {
      const files = await readdir(join(versionsFolder(), version), { recursive: true })
      return `${version}${files.includes("proven") ? " proven" : ""} with ${files.length} files`
    })),
    helpers: () => startup.helperPrograms(),
    windows: async () => (await Promise.all(open.map(({ port }) => said(port).catch(() => ["closed"])))).join("\n"),
    log: () => readFile(appLog(), "utf8"),
  }
  const lines = await Promise.all(Object.entries(facts).map(async ([name, read]) => `${name}: ${await read().then(String, String)}`))
  return `What the failed test left\n${lines.join("\n")}`
}

function versionProgram(version: string): string {
  return currentLayout(currentChannel).program(join(versionsFolder(), version))
}

async function versions(): Promise<string[]> {
  return (await readdir(versionsFolder(), { withFileTypes: true })).filter(entry => entry.isDirectory()).map(({ name }) => name)
}

async function signInToMentat({ browser, window }: Opened, greeting: string): Promise<void> {
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await window.getByRole("button", { name: /Mentat/ }).first().click()
  const site = () => browser.contexts().flatMap(context => context.pages()).find(page => page.url().startsWith("https:"))
  await expect.poll(async () => site()?.getByRole("heading").textContent(), { timeout: 20_000 }).toBe(greeting)
}

/** Starts the installed program the way a shortcut does. The window may belong to a newer version. */
async function openWorkbench(): Promise<Opened> {
  const opened = await openProgram(program, programArguments(), computer.env)
  open.push(opened)
  return opened
}

function programArguments(): string[] {
  return [`--user-data-dir=${computer.data}`, ...host.switches]
}
