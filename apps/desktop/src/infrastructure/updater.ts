import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { readFile, rename, rm } from "node:fs/promises"
import { join } from "node:path"

import { BACKGROUND_SWITCH, INSTALLED_SWITCH, UPDATE_PROBLEM } from "@workbench/contracts"
import { HelperFolder } from "@workbench/helper/folder"
import { writeWhole } from "@workbench/helper/whole-file"
import { currentChannel } from "@workbench/packaging/channel"
import { currentLayout } from "@workbench/packaging/install"
import { stopTree } from "@workbench/programs"
import { app } from "electron"

import { isLink } from "../domain/open-link.ts"
import { candidate, rejected, replacement, trying, withoutActive } from "../domain/versions.ts"
import { BundleStore } from "./bundle-store.ts"
import { LocalHelperLink } from "./helper-link.ts"
import { PlainError, safeCause } from "./safe-cause.ts"
import { SETTINGS_FILE } from "./settings-store.ts"

/** Covers a slow first start, when the system still scans the new files, and the helper's own start. */
const TRIAL_TIMEOUT_MS = 90_000
const POLL_MS = 100

const INSTALLED = `${INSTALLED_SWITCH}=`

/** The program the system installed. Startup entries, shortcuts and restarts name it, and it passes them on. */
export const installedProgram = process.argv.find(argument => argument.startsWith(INSTALLED))?.slice(INSTALLED.length) ?? process.execPath

const startedByInstalled = installedProgram !== process.execPath

export function createBundleStore(): BundleStore {
  return new BundleStore(installedProgram, currentLayout(currentChannel))
}

/** What a start of Workbench itself is for: its window, or the member's routines without one. */
export type StartMode = "desktop" | "background"

let returning = false

/**
 * Starts again at the installed program once this one is gone, which then picks the version to run. Asking twice starts
 * one. It comes back for its window, also when this one began without. The page that a link asked this one for doesn't open
 * a second time: `links` are those that nobody followed yet.
 */
export function comeBack(links: readonly string[] = []): void {
  if (returning) return
  returning = true
  app.relaunch({
    execPath: installedProgram,
    args: [...process.argv.slice(1).filter(argument => !argument.startsWith(INSTALLED) && argument !== BACKGROUND_SWITCH && !isLink(argument, currentChannel.scheme)), ...links],
  })
}

export function restartWorkbench(): void {
  comeBack()
  app.quit()
}

/**
 * Runs before anything else in the installed program. Returns true once another version does what this start was
 * for, so this one has to end. A version that waits for a restart is tried here first, and only a desktop start
 * may do that: the others start unseen. Whatever goes wrong here, the installed version still starts.
 */
export async function passOn(mode: StartMode | "helper"): Promise<boolean> {
  if (!app.isPackaged || startedByInstalled) return false
  try {
    const store = createBundleStore()
    if (Object.keys(await store.read()).length === 0) return false
    switch (mode) {
      case "desktop": return await passOnDesktop(store)
      case "background": return await passOnBackground(store)
      case "helper": return await passOnHelper(store)
    }
  } catch (error) {
    report("choosing the version", error)
    return false
  }
}

/** While a version is being tried, the helper must come from that version too. */
async function passOnHelper(store: BundleStore): Promise<boolean> {
  const { trial } = await store.read()
  if (trial === undefined) return start(await chosen(store))
  const lock = await store.lock()
  lock?.release()
  return start(lock ? await chosen(store) : store.program(trial))
}

/** A version that is being tried needs this member's place for itself, so this start gives way. The helper asks again. */
async function passOnBackground(store: BundleStore): Promise<boolean> {
  const lock = await store.lock()
  if (!lock) return true
  lock.release()
  return start(await chosen(store))
}

/**
 * Makes this the one copy that runs for this member, or tells the one that does what this start was for and returns
 * false. A start without a window can fall into the moment in which another one hands the place to a version it tries,
 * so it asks for the place only as the holder of the store's lock.
 */
export async function takePlace(mode: StartMode): Promise<boolean> {
  if (mode === "desktop" || !app.isPackaged) return app.requestSingleInstanceLock()
  const lock = await createBundleStore().lock()
  if (!lock) return false
  try {
    return app.requestSingleInstanceLock()
  } finally {
    lock.release()
  }
}

/**
 * Only the holder of the store's lock asks for the single-instance lock. A new version needs that one for itself
 * during its trial, and any other start that held it for a moment would turn the new version away.
 */
async function passOnDesktop(store: BundleStore): Promise<boolean> {
  let lock = await store.lock()
  while (!lock) {
    // Another start is trying a version right now, and that one opens the window.
    if ((await store.read()).trial !== undefined) return true
    await pause()
    lock = await store.lock()
  }
  try {
    // The copy that runs brings its window forward, or opens one.
    if (!app.requestSingleInstanceLock()) return true
    const { trial } = await store.read()
    // The computer stopped in the middle of a trial.
    if (trial !== undefined) await settle(store, trial)
    else await rm(savedSettingsIn(app.getPath("userData")), { force: true })
    const next = candidate(await store.read(), app.getVersion())
    if (next !== undefined && await tryNext(store, next)) return true
    const program = await chosen(store)
    if (program === undefined) return false
    app.releaseSingleInstanceLock()
    if (await start(program)) return true
    await store.write(withoutActive(await store.read()))
    return false
  } finally {
    lock.release()
  }
}

async function chosen(store: BundleStore): Promise<string | undefined> {
  const version = replacement(await store.read(), app.getVersion())
  return version === undefined ? undefined : store.program(version)
}

/** Returns false when there is nothing to start, or when the system can't start it and the installed version has to do. */
async function start(program: string | undefined): Promise<boolean> {
  if (program === undefined) return false
  try {
    await launch(program)
    return true
  } catch (error) {
    report("starting the updated version", error)
    return false
  }
}

/** The version writes its log where the installed program writes its own. */
async function launch(program: string): Promise<ChildProcess> {
  const child = spawn(program, [...process.argv.slice(1), `${INSTALLED}${process.execPath}`], { detached: true, stdio: ["ignore", "inherit", "inherit"] })
  await once(child, "spawn")
  child.unref()
  return child
}

/** A helper that hangs can't be asked. It can come from the installed version or from an updated one. */
async function endOldHelper(store: BundleStore, helper: LocalHelperLink): Promise<void> {
  try {
    await helper.end()
  } catch (error) {
    report("asking the old helper to end", error)
    await store.endHelpers()
    // Fails if something else still holds the helper's place.
    await helper.end()
  }
}

/**
 * Copies the settings, ends the old helper, starts the new app and waits until it and its helper work. Until then
 * the previous version stays the chosen one, so a failure or a power cut only has to forget the trial. The new
 * helper is no child of the new app and may be too broken to answer, so it is found by its file. While the old
 * helper stays or the disk has no room for the copy, nothing is tried and the version keeps waiting.
 */
async function tryNext(store: BundleStore, version: string): Promise<boolean> {
  const data = app.getPath("userData")
  try {
    // First, so that a full disk leaves the old helper running.
    await writeWhole(savedSettingsIn(data), await readFile(settingsIn(data), "utf8"))
    await endOldHelper(store, new LocalHelperLink(new HelperFolder(data)))
    await store.write(trying(await store.read()))
  } catch (error) {
    report(`preparing to try ${version}`, error)
    await rm(savedSettingsIn(data), { force: true })
    return false
  }
  let child: ChildProcess | undefined
  try {
    app.releaseSingleInstanceLock()
    child = await launch(store.program(version))
    await untilProven(store, version, child)
  } catch (error) {
    report(`trying ${version}`, error)
    if (child) await stopTree(child)
    await store.end(version).catch((left: unknown) => report("ending the new helper", left))
  }
  return settle(store, version)
}

async function untilProven(store: BundleStore, version: string, child: ChildProcess): Promise<void> {
  const until = Date.now() + TRIAL_TIMEOUT_MS
  while (!await store.isProven(version)) {
    if (child.exitCode !== null || child.signalCode !== null) throw new PlainError("The new version ended before it worked")
    if (Date.now() > until) throw new PlainError("The new version didn't start in time")
    await pause()
  }
}

/** Makes a proven version the chosen one, or returns to the previous one with the settings and consent it had. */
async function settle(store: BundleStore, version: string): Promise<boolean> {
  const data = app.getPath("userData")
  const works = await store.isProven(version)
  try {
    // Already names a proven version as the chosen one.
    const known = await store.read()
    if (works) await rm(savedSettingsIn(data), { force: true })
    else await restoreSettings(data)
    await store.write(works ? known : rejected(known, UPDATE_PROBLEM.start))
  } catch (error) {
    // The version's own mark decides again whenever somebody reads the record.
    report(`recording ${version}`, error)
  }
  return works
}

/** They are back already when the computer stopped right after this step. */
async function restoreSettings(data: string): Promise<void> {
  try {
    await rename(savedSettingsIn(data), settingsIn(data))
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
  }
}

function settingsIn(data: string): string {
  return join(data, SETTINGS_FILE)
}

function savedSettingsIn(data: string): string {
  return `${settingsIn(data)}.before-update`
}

function pause(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, POLL_MS))
}

/** Names the cause without its message, which can hold paths. */
function report(step: string, error: unknown): void {
  console.error(`${step} failed: ${safeCause(error)}`)
}
