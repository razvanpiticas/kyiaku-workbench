import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { _electron, test as base, type ElectronApplication, type Locator, type Page } from "@playwright/test"

import { Computer } from "../fixtures/computer.ts"
import { ProductRealm, RealmServer } from "../fixtures/product-realm.ts"
import type { Routes } from "../fixtures/publishers.ts"

export const DESKTOP = join(import.meta.dirname, "..", "..", "apps", "desktop")
/** What the program calls itself when it runs from the source. */
export const { version: DECLARED_VERSION } = JSON.parse(readFileSync(join(DESKTOP, "package.json"), "utf8")) as { version: string }

/** The member's PowerShell as the list names it: PowerShell 7 where it is installed, as on GitHub's Windows runners. */
export const POWERSHELL = existsSync(join(process.env["ProgramFiles"] ?? "", "PowerShell", "7", "pwsh.exe")) ? "PowerShell 7" : "PowerShell"

/** Nobody listens there, so a request without a fake answer fails like a lost connection instead of reaching a live site. */
const NO_NETWORK = "--proxy-server=http://127.0.0.1:9"

/**
 * Tests run side by side on one desktop, where their windows cover each other. Chromium stops drawing a covered window,
 * and with it its animation frames and size observers, which a member's window on top never misses.
 */
const ALWAYS_DRAWN = ["--disable-features=CalculateNativeWinOcclusion", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"]

/**
 * `pnpm test:e2e:dev` runs a spec against the program that `pnpm dev` keeps built, without a build of its own. The page
 * then comes from the running dev server too. Only a program built by `pnpm dev` reads the variable.
 */
function devPage(): Record<string, string> {
  const server = process.env["WORKBENCH_DEV_SERVER"]
  return server === undefined ? {} : { WORKBENCH_DEV_SERVER: server }
}

export interface Workbench {
  readonly app: ElectronApplication
  readonly window: Page
}

interface Fixtures {
  readonly computer: Computer
  /** True only for tests of the live products. */
  readonly network: boolean
  /** A module that runs in Workbench before its own code. */
  readonly before: string | undefined
  /** How many of the screen's pixels one pixel of a page takes. Undefined leaves it to the screen. */
  readonly scale: number | undefined
  /** Starts the app and waits for no window. */
  readonly launch: (env?: Readonly<Record<string, string>>, switches?: readonly string[]) => Promise<ElectronApplication>
  /** Starts the app, with other variables and Chromium switches for this start if the test names some. */
  readonly start: (env?: Readonly<Record<string, string>>, switches?: readonly string[]) => Promise<Workbench>
  readonly products: Products
}

/** The fake products. They keep their state while the app restarts. */
export interface Products {
  readonly mentat: ProductRealm
  readonly fuseki: ProductRealm
  readonly benevox: ProductRealm
  readonly server: RealmServer
  /** Sends the app's requests for one product's site to its fake, until `cut` ends the connection. */
  serve(app: ElectronApplication, ...ids: ProductId[]): Promise<void>
  cut(app: ElectronApplication, id: ProductId): Promise<void>
  /** Sends the app's requests to the products' tool servers to the fakes. */
  serveTools(app: ElectronApplication): Promise<void>
}

type ProductId = "mentat" | "fuseki" | "benevox"

/** Starts the built app as a separate member. Every app and folder a test opened is gone afterwards. */
export const test = base.extend<Fixtures>({
  network: [false, { option: true }],
  before: [undefined, { option: true }],
  scale: [undefined, { option: true }],
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixture's dependencies from this pattern.
  computer: async ({}, use) => {
    const computer = await Computer.create()
    await use(computer)
    await computer.dispose()
  },
  launch: async ({ computer, network, before, scale }, use) => {
    const running: ElectronApplication[] = []
    await use(async (env, switches = []) => {
      const app = await _electron.launch({ args: [...(before !== undefined ? ["-r", before] : []), DESKTOP, `--user-data-dir=${computer.data}`, ...ALWAYS_DRAWN, ...(network ? [] : [NO_NETWORK]), ...(scale ? [`--force-device-scale-factor=${scale}`] : []), ...switches], env: { ...computer.env, ...devPage(), ...env }, chromiumSandbox: true })
      running.push(app)
      return app
    })
    for (const app of running) await app.close()
  },
  start: async ({ launch }, use) => {
    await use(async (env, switches) => {
      const app = await launch(env, switches)
      return { app, window: await app.firstWindow() }
    })
  },
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixture's dependencies from this pattern.
  products: async ({}, use) => {
    const realms = { mentat: new ProductRealm("mentat"), fuseki: new ProductRealm("fuseki"), benevox: new ProductRealm("benevox") }
    const server = await RealmServer.start(Object.values(realms))
    await use({
      ...realms,
      server,
      serve: async (app, ...ids) => {
        for (const id of ids) await connect(app, `persist:${id}`, server.address, realms[id].product.landing)
      },
      cut: (app, id) => connect(app, `persist:${id}`, null),
      serveTools: async app => {
        for (const partition of ["product-tools", "product-lists"]) await connect(app, partition, server.address)
      },
    })
    server.stop()
  },
})

/**
 * Answers a partition's requests from a local server in place of the network. Without one every request fails to connect.
 * A fake page can't set a cookie, so the sign-in of the fake site is put where a real one keeps it.
 */
async function connect(app: ElectronApplication, partition: string, server: string | null, landing?: string): Promise<void> {
  await app.evaluate(async ({ session }, [name, address, first]) => {
    const realm = session.fromPartition(name)
    const { protocol, cookies } = realm
    const keep = async (url: string, answer: Response) => {
      const value = answer.headers.get("x-signed-in")
      const [known] = await cookies.get({ url, name: "session" })
      if (value === null || value === (known?.value ?? "")) return
      if (value === "") await cookies.remove(new URL("/", url).href, "session")
      else await cookies.set({ url: new URL("/", url).href, name: "session", value, httpOnly: true, secure: true, path: "/", expirationDate: Date.now() / 1000 + 86_400 })
    }
    if (protocol.isProtocolHandled("https")) protocol.unhandle("https")
    protocol.handle("https", async request => {
      if (address === null) return Response.error()
      const body = request.method === "GET" ? undefined : await request.text()
      const authorization = request.headers.get("authorization")
      const headers: Record<string, string> = { "x-address": request.url, ...(authorization !== null && { authorization }) }
      const answer = await fetch(address, { method: request.method, headers, redirect: "manual", signal: request.signal, ...(body !== undefined && { body }) })
      await keep(request.url, answer)
      return answer
    })
    if (address !== null && first !== null) await keep(first, await fetch(address, { headers: { "x-address": first, "x-prime": "1" } }))
  }, [partition, server, landing ?? null] as const)
}

export { expect } from "@playwright/test"

export function row(window: Page, tool: string) {
  return window.locator(`[data-tool="${tool}"]`)
}

/** The row in Settings that says who is signed in on a product's site. */
export function productRow(window: Page, product: string) {
  return window.locator(`[data-product="${product}"]`)
}

export async function openSettings(window: Page): Promise<void> {
  await window.getByRole("button", { name: "Settings" }).click()
  await base.expect(window.getByRole("heading", { name: "Agents and tools" })).toBeVisible()
}

/** Two clicks on the same spot, as fast as a hand does them, whatever is there by then. */
export async function pressTwice(window: Page, button: Locator): Promise<void> {
  const place = await button.boundingBox()
  if (!place) throw new Error("The button isn't on the screen")
  const at = [place.x + place.width / 2, place.y + place.height / 2] as const
  await window.mouse.click(...at)
  await window.waitForTimeout(120)
  await window.mouse.click(...at)
}

/** What a terminal shows, without the parts that scrolled away. */
export function screen(window: Page, name: string) {
  return window.getByRole("region", { name }).locator(".xterm-rows")
}

/** The same as one line, because a terminal breaks a line where its pane ends. */
export async function terminalText(window: Page, name: string): Promise<string> {
  return (await screen(window, `${name} terminal`).innerText()).replaceAll("\n", "")
}

/** The tabs of the console. */
export function tabs(window: Page): Locator {
  return window.getByRole("group", { name: "Sessions" })
}

/** Opens a new tab with an agent or a shell, as the list names it, in the folder of that name, in one picked with Other folder…, or in the last one. */
export async function openTab(window: Page, name: string, folder?: string | { readonly picked: string }): Promise<void> {
  const add = window.getByRole("button", { name: "New tab" })
  await base.expect(add).toBeVisible()
  // Without any tab the list stands in the console.
  const isFirst = await tabs(window).locator(".session").count() === 0
  const list = window.locator(isFirst ? ".console .new-tab" : ".popup .new-tab")
  if (!isFirst) await add.click()
  if (typeof folder === "object") {
    await list.getByRole("button", { name: "Other folder…" }).click()
    // The folder is saved before it is chosen, which a slow disk takes its time for.
    await base.expect(list.getByTitle(folder.picked, { exact: true }).getByRole("radio")).toBeChecked()
  } else if (folder !== undefined) await list.getByRole("radio", { name: new RegExp(`^${folder}\\b`) }).check({ force: true })
  await list.getByRole("button", { name, exact: true }).click()
}

/** Presses a key of the tabs with Ctrl as the system does, which Playwright can't. It goes to the window, or to a product's site. */
export async function pressTabKey(app: ElectronApplication, key: "T" | "W" | "Tab", shift?: "shift", product?: string): Promise<void> {
  await app.evaluate(({ BrowserWindow, session }, { keyCode, modifiers, site }) => {
    const [window] = BrowserWindow.getAllWindows()
    const views = (window?.contentView.children ?? []).flatMap(view => "webContents" in view ? [view.webContents as Electron.WebContents] : [])
    const contents = site === undefined ? window?.webContents : views.find(view => view.session === session.fromPartition(`persist:${site}`))
    for (const type of ["keyDown", "keyUp"] as const) contents?.sendInputEvent({ type, keyCode, modifiers: [...modifiers] })
  }, { keyCode: key, modifiers: ["control", ...shift ? ["shift" as const] : []] as ("control" | "shift")[], site: product })
}

/** A terminal draws its text below a layer that takes the mouse. */
export async function pointAt(window: Page, text: Locator): Promise<{ x: number, y: number }> {
  const box = await text.boundingBox()
  if (!box) throw new Error("The text isn't visible")
  const point = { x: box.x + 5, y: box.y + box.height / 2 }
  await window.mouse.move(point.x, point.y)
  return point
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
  await base.expect.poll(() => program.exitCode, { timeout: 60_000 }).toBe(0)
}

/**
 * Gives the window a size and waits until its page has it. Windows rounds it by a pixel or two on a scaled display,
 * and forgets it when the window moves to a screen with another scale, so it is set again until it holds.
 */
export async function resize(app: ElectronApplication, window: Page, width: number, height: number): Promise<void> {
  await base.expect.poll(async () => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height), { width, height })
    const [inner, outer] = await window.evaluate(() => [innerWidth, innerHeight] as const)
    return Math.max(Math.abs(inner - width), Math.abs(outer - height))
  }).toBeLessThanOrEqual(2)
}

/** Waits until the page fits its window without scrolling. Some of it moves a moment after the window's size changed. */
export async function expectToFit(window: Page): Promise<void> {
  await base.expect.poll(() => window.evaluate(() => {
    const { scrollWidth, scrollHeight } = document.documentElement
    return { sideways: scrollWidth - innerWidth, down: scrollHeight - innerHeight }
  })).toEqual({ sideways: 0, down: 0 })
}

const SHORT_MS = 2000

/**
 * Lets the program give up after two seconds wherever it waits exactly `limit` milliseconds, until the returned function
 * runs. A test of what happens then needn't wait as long as a member, and one with another limit in mind still does.
 */
export async function shorten(app: ElectronApplication, limit: number): Promise<() => Promise<void>> {
  await app.evaluate((_electron, [long, short]) => {
    const { setTimeout: wait } = globalThis
    const expire = AbortSignal.timeout.bind(AbortSignal)
    const cut = (ms?: number) => ms === long ? short : ms
    globalThis.setTimeout = Object.assign(((run: () => void, ms?: number, ...values: []) => wait(run, cut(ms), ...values)) as typeof wait, wait)
    AbortSignal.timeout = ms => expire(cut(ms) ?? ms)
    Object.assign(globalThis, { restoreLimits: () => { Object.assign(globalThis, { setTimeout: wait }); AbortSignal.timeout = expire } })
  }, [limit, SHORT_MS] as const)
  return () => app.evaluate(() => { (globalThis as unknown as { restoreLimits: () => void }).restoreLimits() })
}

let asked = 0

/**
 * Asks the program in a terminal how wide it is. A new size reaches it some time after the window, so poll this. Every
 * question has a number, because the last answer may still be on screen when the next question is typed.
 */
export async function columnsOf(window: Page, terminal: Locator): Promise<number> {
  asked += 1
  const answer = new RegExp(`columns ${asked} (\\d+)\\s*>\\s*$`)
  await window.keyboard.type(`columns ${asked}\r`)
  await base.expect(terminal).toContainText(answer)
  return Number(answer.exec(await terminal.innerText())?.[1])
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

/** The page of a product's view. Nothing comes back while the product has none. */
export function siteOf(app: ElectronApplication, realm: ProductRealm): Page | undefined {
  const { origin, identity } = realm.product
  return app.context().pages().find(page => page.url().startsWith(origin) || page.url().startsWith(`${identity.origin}${identity.path}`))
}

export interface ViewState {
  readonly visible: boolean
  readonly bounds: Readonly<Record<"x" | "y" | "width" | "height", number>>
  readonly url: string
}

/** Where each product view is, and whether the member sees it. */
export function views(app: ElectronApplication): Promise<ViewState[]> {
  return app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows()[0]?.contentView.children ?? [])
    .flatMap(view => "webContents" in view
      ? [{ visible: view.getVisible(), bounds: view.getBounds(), url: (view.webContents as Electron.WebContents).getURL() }]
      : []))
}

/** The room the window leaves for a site, rounded like the host places it. */
export function slotOf(window: Page): Promise<ViewState["bounds"]> {
  return window.locator(".slot").evaluate(element => {
    const { left, top, right, bottom } = element.getBoundingClientRect()
    const [x, y] = [Math.round(left), Math.round(top)]
    return { x, y, width: Math.round(right) - x, height: Math.round(bottom) - y }
  })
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
