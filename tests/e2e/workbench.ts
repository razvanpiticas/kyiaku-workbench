import { join } from "node:path"

import { _electron, test as base, type ElectronApplication, type Page } from "@playwright/test"

import { Computer } from "../fixtures/computer.ts"
import type { Routes } from "../fixtures/publishers.ts"

export const DESKTOP = join(import.meta.dirname, "..", "..", "apps", "desktop")

export interface Workbench {
  readonly app: ElectronApplication
  readonly window: Page
}

interface Fixtures {
  readonly computer: Computer
  /** Starts the app, with other variables for this start if the test names some. */
  readonly start: (env?: Readonly<Record<string, string>>) => Promise<Workbench>
}

/** Starts the built app as a separate member. Every app and folder a test opened is gone afterwards. */
export const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixture's dependencies from this pattern.
  computer: async ({}, use) => {
    const computer = await Computer.create()
    await use(computer)
    await computer.dispose()
  },
  start: async ({ computer }, use) => {
    const running: ElectronApplication[] = []
    await use(async env => {
      const app = await _electron.launch({ args: [DESKTOP, `--user-data-dir=${computer.data}`], env: { ...computer.env, ...env }, chromiumSandbox: true })
      running.push(app)
      return { app, window: await app.firstWindow() }
    })
    for (const app of running) await app.close()
  },
})

export { expect } from "@playwright/test"

export function row(window: Page, tool: string) {
  return window.locator(`[data-tool="${tool}"]`)
}

/** Closes the window the way a member does, which also ends the program. */
export async function closeWindow(app: ElectronApplication): Promise<void> {
  // The program may be gone before it could answer, so the window closes a moment later.
  await app.evaluate(({ BrowserWindow }) => { setTimeout(() => BrowserWindow.getAllWindows()[0]?.close(), 0) })
}

/** Closes the window and waits until the program is gone, even if something it started still runs. */
export async function leave(app: ElectronApplication): Promise<void> {
  const program = app.process()
  await closeWindow(app)
  await base.expect.poll(() => program.exitCode, { timeout: 10_000 }).toBe(0)
}

interface Route {
  readonly body: string
  /** Keeps sending the body until the app stops reading. */
  readonly endless?: boolean
}

/**
 * Answers the app's publisher requests in place of the network. Addresses without an answer fail to connect.
 * The replacement lives in the test only: the app knows nothing about it.
 */
export async function servePublishers(app: ElectronApplication, routes: Routes, endless?: string): Promise<void> {
  const answers: Record<string, Route> = Object.fromEntries(
    Object.entries(routes).map(([url, bytes]) => [url, { body: bytes.toString("base64"), endless: url === endless }]))
  await app.evaluate(({ session }, served) => {
    const { protocol } = session.fromPartition("publishers")
    if (protocol.isProtocolHandled("https")) protocol.unhandle("https")
    protocol.handle("https", request => {
      const route = served[request.url]
      if (!route) return Response.error()
      const bytes = Buffer.from(route.body, "base64")
      if (!route.endless) return new Response(bytes)
      return new Response(new ReadableStream({
        pull: async controller => {
          await new Promise(resolve => setTimeout(resolve, 20))
          controller.enqueue(new Uint8Array(bytes))
        },
      }))
    })
  }, answers)
}

/** Serves one plain page for a product instead of its live site, or cuts its connection. */
export async function serveProduct(app: ElectronApplication, product: string, html: string | undefined): Promise<void> {
  await app.evaluate(({ session }, [partition, page]) => {
    const { protocol } = session.fromPartition(partition)
    if (protocol.isProtocolHandled("https")) protocol.unhandle("https")
    protocol.handle("https", () => page === null ? Response.error() : new Response(page, { headers: { "content-type": "text/html" } }))
  }, [`persist:${product}`, html ?? null] as const)
}

/** Records the pages the app asks the system browser to open, without opening them. */
export async function recordBrowser(app: ElectronApplication): Promise<() => Promise<string[]>> {
  await app.evaluate(({ shell }) => {
    const opened: string[] = []
    Object.assign(globalThis, { opened })
    shell.openExternal = url => {
      opened.push(url)
      return Promise.resolve()
    }
  })
  return () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)
}
