import { spawn } from "node:child_process"
import { once } from "node:events"
import { open, readFile } from "node:fs/promises"
import { createServer, type AddressInfo } from "node:net"
import { join } from "node:path"

import { chromium, expect, test, type Browser, type Page } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"
import { currentLayout } from "@workbench/packaging/install"

import type { Computer } from "../fixtures/computer.ts"
import { installedFolder, MODULE_CACHE } from "./windows.ts"

export interface Opened {
  readonly browser: Browser
  readonly window: Page
  readonly port: number
  /** Closes the window the way a member does and waits until the program is gone. */
  leave(): Promise<void>
}

/** The program that the system's package installed. */
export function programOf(computer: Computer): string {
  return process.platform === "win32" ? join(installedFolder(computer), "Workbench Test.exe") : "/opt/Workbench Test/workbench-test"
}

/** Where this member's newer versions are kept. */
export function versionsOf(computer: Computer): string {
  return process.platform === "win32" ? currentLayout(currentChannel).versions(programOf(computer)) : join(computer.home, ".local", "share", "workbench-test", "versions")
}

/** Where every program a test opened writes its log, one after the other. */
export function appLog(): string {
  return test.info().outputPath("app.log")
}

/** Starts a program without a tie to the test. A newer version that takes over keeps the port and the log. */
export async function openProgram(file: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<Opened> {
  const port = await freePort()
  const log = await open(appLog(), "a")
  try {
    spawn(file, [...args, `--remote-debugging-port=${port}`], { env: { ...env, ...MODULE_CACHE }, detached: true, stdio: ["ignore", log.fd, log.fd] }).unref()
  } finally {
    await log.close()
  }
  return connect(port)
}

/** A new version is on trial, with its window still hidden, until the installed program has recorded it. */
export async function inUse(versions: string, version: string): Promise<void> {
  await expect.poll(async () => (JSON.parse(await readFile(join(versions, "bundles.json"), "utf8")) as { active?: string }).active, { timeout: 90_000 }).toBe(version)
}

export function notice(window: Page) {
  return window.locator(".update")
}

async function connect(port: number): Promise<Opened> {
  let found: { browser: Browser, window: Page } | undefined
  await expect.poll(async () => {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined)
    const window = browser?.contexts().flatMap(context => context.pages()).find(page => page.url().startsWith("app:"))
    if (browser && window) found = { browser, window }
    else await browser?.close()
    return found !== undefined
  }, { timeout: 120_000 }).toBe(true)
  if (!found) throw new Error("No window")
  const { browser, window } = found
  return {
    browser, window, port,
    leave: async () => {
      if (!browser.isConnected()) return
      await window.evaluate(() => setTimeout(() => self.close(), 0))
      await expect.poll(() => isFree(port), { timeout: 30_000 }).toBe(true)
    },
  }
}

/** What every window behind this port says now. The program there may be another one than at the start. */
export async function said(port: number): Promise<string[]> {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  try {
    return await Promise.all(browser.contexts().flatMap(context => context.pages()).map(page => page.locator("body").innerText({ timeout: 2000 })))
  } finally {
    await browser.close()
  }
}

/** A version on trial has a window too, still hidden, so the right one is known by what it says. */
export async function connectTo(text: string, port: number): Promise<Opened> {
  for (;;) {
    const opened = await connect(port)
    const said = opened.window.getByText(text, { exact: true }).waitFor({ timeout: 60_000 }).then(() => true, () => false)
    if (await said) return opened
  }
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1")
  await once(server, "listening")
  const { port } = server.address() as AddressInfo
  server.close()
  return port
}

async function isFree(port: number): Promise<boolean> {
  return fetch(`http://127.0.0.1:${port}/json/version`).then(() => false, () => true)
}
