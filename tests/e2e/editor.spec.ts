import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import type { ElectronApplication, Frame, Page } from "@playwright/test"
import { run } from "@workbench/programs"
import { fingerprintOf } from "@workbench/video-engine/fingerprint"

import { TOOLS } from "../../packaging/video-tools/built.ts"
import { INSTALLED_VIDEO_TOOLS_HOOK, VIDEO_TOOLS_HOOK, VideoToolsHost } from "../fixtures/video-tools-host.ts"
import { AGENTS, connectAgent, dataOf, memberClicks, textOf } from "./agent-session.ts"
import { DECLARED_VERSION, expect, openSettings, row, screen, siteOf, tabs, test, type Products, type Workbench } from "./workbench.ts"

/** What a page of a site can reach of this computer, and what a hello from there is answered. */
const reach = async (frame: Frame) => frame.evaluate(async () => {
  const link = (window as { kyiakuEditor?: { version: number, ask(question: string): Promise<string> } }).kyiakuEditor
  if (link === undefined) return undefined
  return { version: link.version, isFrozen: Object.isFrozen(link), answer: JSON.parse(await link.ask(JSON.stringify({ v: 1, do: "hello", with: {} }))) as unknown }
})

test("Only Benevox's own page has the link to this computer, not a frame in it, its sign-in or another product", async ({ products, start }) => {
  products.benevox.page = "<h1>Projects</h1><iframe src=\"/dashboard/frame\"></iframe>"
  products.mentat.member = "member"
  const { app, window } = await start()
  await products.serve(app, "benevox", "mentat")
  await window.getByRole("button", { name: "Set up later" }).click()

  await window.getByRole("button", { name: "Benevox", exact: true }).click()
  await expect.poll(() => siteOf(app, products.benevox)?.getByRole("heading").textContent()).toBe("Public page")
  await siteOf(app, products.benevox)?.evaluate(() => document.getElementById("signIn")?.click())
  await expect.poll(() => siteOf(app, products.benevox)?.getByRole("heading").textContent()).toBe("Sign in")
  const site = siteOf(app, products.benevox)
  if (!site) throw new Error("Benevox has no view")
  expect(await reach(site.mainFrame())).toBeUndefined()

  // The page asks as soon as it is there, before the product confirmed the member.
  await site.evaluate(() => document.getElementById("continue")?.click())
  await expect.poll(() => site.getByRole("heading").textContent()).toBe("Projects")
  const place = expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown
  const media = expect.stringMatching(/^kyiaku-media:\/\/[0-9a-f]{32}$/) as unknown
  const first = await reach(site.mainFrame())
  // Whether it offers video tools depends on whether a package was made from this program.
  expect(first).toMatchObject({ version: 1, isFrozen: true, answer: { ok: true, value: { version: 1, workbench: DECLARED_VERSION, place, media } } })
  const [frame] = site.mainFrame().childFrames()
  if (!frame) throw new Error("The page has no frame")
  expect(await reach(frame)).toBeUndefined()

  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect.poll(() => siteOf(app, products.mentat)?.getByRole("heading").textContent()).toBe("Product page")
  const mentat = siteOf(app, products.mentat)
  if (!mentat) throw new Error("Mentat has no view")
  expect(await reach(mentat.mainFrame())).toBeUndefined()
})

test("a page of Benevox fills the whole screen for a video and gives it back, and a site gets nothing else of the computer", async ({ products, start }) => {
  products.benevox.member = "member"
  products.benevox.page = "<button onclick=\"document.getElementById('video').requestFullscreen()\">Full screen</button><p id=\"video\">Video</p>"
    + "<iframe allow=\"fullscreen\" srcdoc=\"<button onclick='void document.body.requestFullscreen()'>Frame</button>\"></iframe>"
  const { app, window } = await start()
  await products.serve(app, "benevox")
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Benevox", exact: true }).click()
  await expect.poll(() => siteOf(app, products.benevox)?.locator("#video").textContent()).toBe("Video")
  const site = siteOf(app, products.benevox)
  if (!site) throw new Error("Benevox has no view")

  /** How the window stands, and which part of it the site has. */
  const place = () => app.evaluate(({ BrowserWindow, session }) => {
    const [main] = BrowserWindow.getAllWindows()
    const view = main?.contentView.children.find(child => "webContents" in child && (child.webContents as Electron.WebContents).session === session.fromPartition("persist:benevox"))
    const { width, height } = main?.getContentBounds() ?? {}
    return { isFull: main?.isFullScreen(), whole: { x: 0, y: 0, width, height }, site: view?.getBounds() }
  })
  const before = await place()
  expect(before.isFull).toBe(false)
  expect(before.site).not.toEqual(before.whole)

  await site.getByRole("button", { name: "Full screen" }).click()
  await expect.poll(async () => {
    const { isFull, whole, site: filled } = await place()
    return isFull && JSON.stringify(filled) === JSON.stringify(whole)
  }).toBe(true)
  expect(await site.evaluate(() => document.fullscreenElement?.id)).toBe("video")

  // Escape as the system sends it, which goes to the site while it has the keyboard.
  await app.evaluate(({ session, webContents }) => {
    const contents = webContents.getAllWebContents().find(candidate => candidate.session === session.fromPartition("persist:benevox"))
    for (const type of ["keyDown", "keyUp"] as const) contents?.sendInputEvent({ type, keyCode: "Escape" })
  })
  await expect.poll(place).toEqual(before)
  expect(await site.evaluate(() => document.fullscreenElement)).toBeNull()

  await site.frameLocator("iframe").getByRole("button", { name: "Frame" }).click()
  // Asked for, not used: before it uses one, Chromium looks at every camera of the computer, which can take it minutes.
  expect(await site.evaluate(async () => Promise.all((["camera", "microphone", "notifications"] as PermissionName[]).map(async name => (await navigator.permissions.query({ name })).state)))).toEqual(["denied", "denied", "denied"])
  expect(await site.evaluate(() => Notification.requestPermission())).toBe("denied")
  // The frame's own wish was refused before the site's others were.
  expect(await place()).toEqual(before)
  expect(await site.mainFrame().childFrames()[0]?.evaluate(() => document.fullscreenElement)).toBeNull()
})

/** Starts an agent as soon as the page is there and its member confirmed, before anybody pressed anything. */
const STARTS_BY_ITSELF = `<p id="by-itself"></p><script>{
  const ask = (name, input) => kyiakuEditor.ask(JSON.stringify({ v: 1, do: name, with: input }))
  const start = () => ask("agents.start", { projectId: "0199f0d0-0000-7000-8000-0000000000a1", agent: "Claude Code" })
  ask("hello", {}).then(() => start().catch(() => "refused"), () => "no hello").then(said => { document.getElementById("by-itself").textContent = said })
}</script>`

test("only a press of the founder on Benevox's page types their request into the tab of the free agent and sends it, and never over what they typed themselves", async ({ computer, products, start }) => {
  products.benevox.page = `<h1>Product page</h1><button id="send">Send</button><output></output>${STARTS_BY_ITSELF}`
  const [claude] = AGENTS
  const { app, window } = await connectAgent({ computer, products, start }, claude, ["benevox"], { takesRequests: true })
  const terminal = screen(window, "Claude Code terminal")
  await window.getByRole("button", { name: "Benevox", exact: true }).click()
  const site = siteOf(app, products.benevox)
  if (!site) throw new Error("Benevox has no view")
  const [PROJECT, WORDS] = ["0199f0d0-0000-7000-8000-0000000000a1", "Make the first cut of “My video”."]
  await site.evaluate(([projectId, words]) => {
    const link = (window as unknown as { kyiakuEditor: { ask(question: string): Promise<string>, hear(listener: (event: string) => void): () => void } }).kyiakuEditor
    const ask = async (name: string, input: object) => (JSON.parse(await link.ask(JSON.stringify({ v: 1, do: name, with: input }))) as { value: { tabId: string } }).value
    const list = async () => { document.querySelector("output")?.replaceChildren(JSON.stringify(await ask("agents.list", { projectId }))) }
    // The page asks again only when Workbench tells it to.
    link.hear(event => { if (event === "{\"kind\":\"agents\"}") void list() })
    document.querySelector("button")?.addEventListener("click", ({ currentTarget }) => {
      void list().then(async () => ask("agents.send", { projectId, tabId: (await ask("agents.list", { projectId })).tabId, words })).then(sent => JSON.stringify(sent), () => "refused").then(said => { (currentTarget as HTMLElement).textContent = said })
    })
    return list()
  }, [PROJECT, WORDS] as const)
  await expect(site.locator("#by-itself")).toHaveText("refused")
  await expect(tabs(window).getByRole("button", { name: /^Close/ })).toHaveCount(1)
  const [list, button] = [site.locator("output"), site.getByRole("button")]
  await expect(list).toContainText("\"agent\":\"Claude Code\",\"number\":1,\"state\":\"Ready\",\"hasUnsentText\":false")

  // The founder began a sentence of their own there.
  await window.getByRole("region", { name: "Claude Code terminal" }).getByRole("textbox").focus()
  await window.keyboard.type("wait")
  await expect(list).toContainText("\"hasUnsentText\":true")
  await button.click()
  await expect(button).toHaveText("{\"outcome\":\"UnsentText\"}")
  await expect(terminal).not.toContainText("Make the first cut")
  for (let letter = 0; letter < "wait".length; letter += 1) await window.keyboard.press("Backspace")
  await expect(list).toContainText("\"state\":\"Ready\",\"hasUnsentText\":false")

  await button.click()
  await expect(button).toHaveText("{\"outcome\":\"Sent\"}")
  await expect(terminal).toContainText(`you said ${WORDS}`)
  await expect(list).toContainText("\"state\":\"Working\"")
  await expect(tabs(window).getByRole("button", { name: /^Claude Code in .*, working$/ })).toBeVisible()
  await button.click()
  await expect(button).toHaveText("{\"outcome\":\"Busy\"}")

  // The agent clicks there itself, which the page can't tell from the founder.
  const { text } = dataOf<{ text: string }>(await computer.ask("claude", "read_page"))
  const handle = /\[(e\d+-\d+) button/.exec(text)?.[1]
  expect((await computer.ask("claude", "click", { handle })).failed).toBeUndefined()
  await expect(button).toHaveText("refused")
  await memberClicks(app, site, "send")
  await expect(button).toHaveText("{\"outcome\":\"Busy\"}")
})

test("Stop on Benevox's page presses Escape in the agent's tab and lets nothing of that run pass, and Benevox hears of a tab that was closed", async ({ computer, products, start }) => {
  products.benevox.page = "<h1>Product page</h1><button>Stop</button>"
  const [claude] = AGENTS
  const { app, window } = await connectAgent({ computer, products, start }, claude, ["benevox"], { takesRequests: true })
  const { videos } = products.benevox
  const projectId = "0199f0d0-0000-7000-8000-0000000000a1"
  /** The agent works on the project, which it says in its tab too. */
  const begin = async () => {
    await window.getByRole("region", { name: "Claude Code terminal" }).getByRole("textbox").focus()
    await window.keyboard.type("work\r")
    const { id } = dataOf<{ id: string }>(await computer.ask("claude", "benevox_start_run", { request: { editProjectId: projectId } }))
    await expect.poll(() => videos.heard.filter(({ run }) => run === id)).toEqual([{ run: id, what: "standing", said: { program: "Claude Code", waitsFor: null } }])
    return id
  }
  const edit = async (runId: string) => textOf(await computer.ask("claude", "benevox_make_edits", { request: { projectId, runId } }))

  const stopped = await begin()
  expect(await edit(stopped)).toContain("made")
  await window.getByRole("button", { name: "Benevox", exact: true }).click()
  const site = siteOf(app, products.benevox)
  if (!site) throw new Error("Benevox has no view")
  await site.evaluate(input => {
    const { kyiakuEditor } = window as unknown as { kyiakuEditor: { ask(question: string): Promise<string> } }
    document.querySelector("button")?.addEventListener("click", ({ currentTarget }) => {
      void kyiakuEditor.ask(JSON.stringify({ v: 1, do: "agents.stop", with: input })).then(answer => { (currentTarget as HTMLElement).textContent = answer })
    })
  }, { projectId, runId: stopped })
  await site.getByRole("button").click()
  await expect(site.getByRole("button")).toHaveText("{\"ok\":true,\"value\":null}")
  await expect(screen(window, "Claude Code terminal")).toContainText("you pressed Escape")
  expect(await edit(stopped)).toMatch(/^The founder stopped this work\./)
  expect(videos.edited).toEqual([stopped])

  // It works on in spite of Escape, and doesn't put itself back to work. Once it rests, whatever it does is the founder's word.
  expect(textOf(await computer.ask("claude", "benevox_start_run", { request: { editProjectId: projectId } }))).toMatch(/^The founder stopped this work\./)
  await window.getByRole("region", { name: "Claude Code terminal" }).getByRole("textbox").focus()
  await window.keyboard.type("rest\r")
  await expect(tabs(window).getByRole("button", { name: /, working$/ })).toHaveCount(0)
  const left = await begin()
  await tabs(window).getByRole("button", { name: /^Close/ }).click()
  await window.getByRole("alertdialog", { name: "Close tab" }).getByRole("button", { name: "Close tab" }).click()
  await expect.poll(() => videos.heard.at(-1)).toEqual({ run: left, what: "lost", said: { reason: "TabClosed", says: null, worksAgainAtUtc: null } })
  expect(videos.heard.filter(({ run, what }) => run === stopped && what === "lost")).toEqual([])
})

/** What a stretch of a video shows, as the page names it. */
const SHOWN = "ab".repeat(32)
/** Where the finished parts of videos lie. */
const partsOf = (data: string) => join(data, "video", "parts")
const partFiles = async (data: string) => (await readdir(partsOf(data), { recursive: true })).filter(name => /\.(?:h264|aac)$/.test(name))

/** Adds a finished part to those of a running Workbench. Its list says how large it is: the file itself is nearly empty. */
async function addPart(data: string, bytes: number): Promise<void> {
  const folder = join(partsOf(data), SHOWN.slice(0, 2))
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, `${SHOWN}.h264`), "part")
  const list = new DatabaseSync(join(partsOf(data), "parts.db"))
  list.prepare("INSERT INTO parts (key, ending, bytes, sha256, about, used_at) VALUES (?, 'h264', ?, '', '', 1)").run(SHOWN, bytes)
  list.close()
}

test.describe("with video tools to download", () => {
  test.use({ before: VIDEO_TOOLS_HOOK })
  let host: VideoToolsHost
  test.beforeEach(async () => { host = await VideoToolsHost.small() })
  test.afterEach(() => host.stop())

  test("Settings names video editing and the finished parts only to a member of Benevox whose page asked for it, and there both come and go", async ({ computer, products, start }) => {
    products.mentat.member = "member"
    products.benevox.member = "member"
    const { app, window } = await start(host.env)
    await products.serve(app, "mentat")
    await window.getByRole("button", { name: "Set up later" }).click()
    await window.getByRole("button", { name: "Mentat", exact: true }).click()
    await expect.poll(() => siteOf(app, products.mentat)?.getByRole("heading").textContent()).toBe("Product page")
    await openSettings(window)
    await expect(window.getByRole("main")).not.toContainText(/video/i)
    // Nothing of the product that edits videos is on the disk of a member who never opened it.
    expect(await readdir(join(computer.data, "Partitions"))).not.toContain("benevox")
    expect(await readdir(computer.data)).not.toContain("video")

    await products.serve(app, "benevox")
    await window.getByRole("button", { name: "Workspace", exact: true }).click()
    await window.getByRole("button", { name: "Benevox", exact: true }).click()
    await expect.poll(() => siteOf(app, products.benevox)?.getByRole("heading").textContent()).toBe("Product page")
    const site = siteOf(app, products.benevox)
    if (!site) throw new Error("Benevox has no view")
    expect(await reach(site.mainFrame())).toMatchObject({ answer: { value: { abilities: expect.arrayContaining(["tools", "recordings", "words", "exports"]) as unknown, tools: { status: "NotInstalled" } } } })
    await openSettings(window)
    await expect(window.getByRole("main")).not.toContainText(/video/i)

    // The page asks, and Settings follows the same download.
    const letGo = host.hold()
    await site.evaluate(() => (window as unknown as { kyiakuEditor: { ask(question: string): Promise<string> } }).kyiakuEditor.ask(JSON.stringify({ v: 1, do: "tools.install", with: {} })))
    const editing = row(window, "video-editing")
    await expect(editing).toContainText(/Downloading… \d+%/)
    await editing.getByRole("button", { name: "Stop" }).click()
    await expect(editing).toContainText("Not installed")
    await expect(editing).toContainText("Opens, cuts and makes videos in Benevox. The download is")
    letGo()
    await editing.getByRole("button", { name: "Install" }).click()
    await expect(editing.locator(".state")).toHaveText("Installed")
    await expect(editing.locator(".detail")).toHaveText(/^1\.0\.0 · \d+ MB$/)

    const [parts, size] = [row(window, "finished-parts"), row(window, "finished-parts").locator(".detail")]
    await expect(size).toHaveText("0 GB of at most 20 GB")
    await expect(parts).toContainText("Finished parts of your videos")
    await expect(parts).toContainText("They make your next export quick. Your projects and videos don't need them.")
    await expect(parts.getByRole("button")).toHaveCount(0)
    /** Workbench counts them whenever one comes or goes, here with a project that has none. */
    const count = () => site.evaluate(() => (window as unknown as { kyiakuEditor: { ask(question: string): Promise<string> } }).kyiakuEditor.ask(JSON.stringify({ v: 1, do: "projects.deleted", with: { projectId: "0199f0d0-0000-7000-8000-0000000000a1" } })))
    // Other tools make other parts, so those that came with the download begin with none.
    await count()
    // 3.2 GB, and 3.3 GB with the tools.
    const bytes = 3_249_000_000
    await addPart(computer.data, bytes)
    await count()
    await expect(size).toHaveText("3.2 GB of at most 20 GB")
    await parts.getByRole("button", { name: "Clear" }).click()
    await expect(size).toHaveText("0 GB of at most 20 GB")
    await expect(parts.getByRole("button")).toHaveCount(0)
    expect(await partFiles(computer.data)).toEqual([])

    await editing.getByRole("button", { name: "Remove" }).click()
    const question = editing.getByRole("region", { name: "Remove video editing?" })
    await expect(question).toContainText(/It frees \d+ MB\. Your projects and your recordings stay\. To edit again, you download it again\./)
    await addPart(computer.data, bytes)
    await count()
    await expect(question).toContainText("It frees 3.3 GB. The finished parts of your videos go too. Your projects and your recordings stay. To edit again, you download it again.")
    await question.getByRole("button", { name: "Remove" }).click()
    await expect(editing.locator(".state")).toHaveText("Not installed")
    await expect(editing.getByRole("button", { name: "Install" })).toBeVisible()
    await expect(parts).toHaveCount(0)
    expect(await partFiles(computer.data)).toEqual([])
  })
})

/** Every request of every browser storage of the program, with how much it sent. */
const watchRequests = (app: ElectronApplication) => app.evaluate(({ app: program, session }) => {
  const sent: { readonly url: string, readonly bytes: number }[] = []
  // Every way out of the computer. A request to the editor's own scheme stays here, and one whose body is a stream would wait for ever for whoever reads it here.
  const urls = ["http", "https", "ws", "wss"].map(scheme => `${scheme}://*/*`)
  const watch = (one: Electron.Session) => one.webRequest.onBeforeSendHeaders({ urls }, ({ url, uploadData = [] }, goOn) => {
    // A body that isn't bytes in memory is a file or a stream, which could be anything.
    sent.push({ url, bytes: uploadData.reduce((sum, { bytes }) => sum + (bytes.length > 0 ? bytes.length : Infinity), 0) })
    goOn({})
  })
  program.on("session-created", watch)
  for (const one of [session.defaultSession, session.fromPartition("persist:benevox"), session.fromPartition("video-tools")]) watch(one)
  Object.assign(globalThis, { sentRequests: () => sent })
})

/** What leaves the computer: every request with a body. */
const sentAway = async (app: ElectronApplication) => {
  const sent = await app.evaluate(() => (globalThis as unknown as { sentRequests(): { url: string, bytes: number }[] }).sentRequests())
  expect(sent.some(({ url }) => url.startsWith("https://"))).toBe(true)
  return sent.filter(({ bytes }) => bytes > 0)
}

/** Works with the link as Benevox's own page does. */
class EditorPage {
  readonly #site: Page
  readonly #chosen: string

  private constructor(site: Page, chosen: string) {
    this.#site = site
    this.#chosen = chosen
  }

  /** @param chosen The file that answers the computer's window for choosing one. */
  static async of(site: Page, chosen: string): Promise<EditorPage> {
    await site.evaluate(() => {
      const link = (window as unknown as { kyiakuEditor: { ask(question: string): Promise<string>, hear(listener: (event: string) => void): () => void } }).kyiakuEditor
      const told: { readonly kind: string }[] = []
      link.hear(event => told.push(JSON.parse(event) as { kind: string }))
      const ask = async (name: string, input: object) => (JSON.parse(await link.ask(JSON.stringify({ v: 1, do: name, with: input }))) as { value: unknown }).value
      Object.assign(window, { ask, told })
    })
    return new EditorPage(site, chosen)
  }

  ask<Value>(name: string, input: object = {}): Promise<Value> {
    return this.#site.evaluate(([question, what]) => (window as unknown as { ask(name: string, input: object): Promise<unknown> }).ask(question, what), [name, input] as const) as Promise<Value>
  }

  /** Lets the member choose a file. */
  async pick(path: string, use?: "Camera" | "PictureOrClip" | "Music"): Promise<string> {
    await writeFile(this.#chosen, path)
    const { files: [file] } = await (use === undefined ? this.ask<{ files: { id: string }[] }>("recordings.pick") : this.ask<{ files: { id: string }[] }>("files.pick", { for: use }))
    if (!file) throw new Error(`${path} wasn't added`)
    return file.id
  }

  async folder(path: string): Promise<string> {
    await writeFile(this.#chosen, path)
    return (await this.ask<{ id: string }>("folder.choose")).id
  }

  /** How many bytes the page reads at an address of the editor's scheme. */
  async read(address: string): Promise<number> {
    const { media } = await this.ask<{ media: string }>("hello")
    return this.#site.evaluate(async from => (await (await fetch(from)).arrayBuffer()).byteLength, `${media}/${address}`)
  }

  /** Hands over a file of a look as Benevox's page does: in pieces, as it reads them. */
  async giveLookFile(name: string, path: string) {
    const file = await readFile(path)
    const { media } = await this.ask<{ media: string }>("hello")
    const query = new URLSearchParams({ name, fingerprint: await fingerprintOf(path), bytes: String(file.length) })
    return this.#site.evaluate(async ([address, bytes]) => {
      const whole = Uint8Array.from(atob(bytes), letter => letter.charCodeAt(0))
      let from = 0
      const body = new ReadableStream({ pull: stream => {
        if (from >= whole.length) return stream.close()
        stream.enqueue(whole.slice(from, from += 5_000))
      } })
      const sending: RequestInit & { readonly duplex: "half" } = { method: "POST", body, duplex: "half" }
      return (await fetch(address, sending)).json() as Promise<{ ok: true, value: { id: string } } | { ok: false }>
    }, [`${media}/look-file?${query}`, file.toString("base64")] as const)
  }

  /** What a frame of another origin in the page gets of these addresses, which the page itself may ask for. */
  async readElsewhere(...addresses: readonly string[]): Promise<unknown[]> {
    const { media } = await this.ask<{ media: string }>("hello")
    await this.#site.evaluate(() => new Promise(resolve => {
      const frame = document.createElement("iframe")
      frame.setAttribute("sandbox", "allow-scripts")
      frame.srcdoc = "<h1>Another website</h1>"
      frame.addEventListener("load", resolve)
      document.body.append(frame)
    }))
    const other = this.#site.mainFrame().childFrames().at(-1)
    return Promise.all(addresses.map(address => other?.evaluate(async ([url, method]) => {
      const answer = await fetch(url, { method, ...method === "POST" && { body: "picture" } })
      return { status: answer.status, bytes: (await answer.arrayBuffer()).byteLength }
    }, [`${media}/${address}`, address.startsWith("stretch/") ? "POST" : "GET"] as const)))
  }

  /** Orders an export of 60 pictures of 320 by 180, and draws it for Workbench to encode. */
  async exportDrawn(order: { readonly id: string, readonly folder: string, readonly sound: readonly object[], readonly files?: readonly string[], readonly loudness?: object, readonly stretches?: readonly object[] }): Promise<void> {
    await this.ask("exports.start", {
      projectId: "0199f0d0-0000-7000-8000-0000000000a1", fileName: "My video", whenTaken: "KeepBoth", size: "AsRecorded", width: 320, height: 180, frameRate: 30, bitsPerSecond: 1_000_000,
      filmVersion: 1, frames: 60, stretches: [{ fromFrame: 0, toFrame: 60 }], lines: [{ startMs: 0, endMs: 900, text: "Hi." }], ...order,
    })
    const isAsked = (needsPictures: boolean) => this.#site.evaluate(wanted => (window as unknown as { told: object[] }).told.some(event => JSON.stringify(event).includes(`"needsPictures":${wanted}`)), needsPictures)
    await expect.poll(() => isAsked(false)).toBe(true)
    // This page has no encoder of its own.
    await this.ask("stretches.failed", { exportId: order.id, index: 0 })
    await expect.poll(() => isAsked(true)).toBe(true)
    await this.#site.evaluate(async exportId => {
      const page = globalThis as unknown as Window & { ask(name: string, input: object): Promise<unknown> }
      const { ask: askLink } = page
      const arrived = new Promise<MessagePort>(resolve => page.addEventListener("message", ({ source, data, ports: [port] }) => {
        if (source === page && JSON.stringify(data) === JSON.stringify({ kind: "kyiakuEditor.stretchPort", exportId, index: 0 }) && port) resolve(port)
      }))
      await askLink("stretches.port", { exportId, index: 0 })
      const port = await arrived
      for (let picture = 0; picture < 60; picture += 1) {
        const taken = new Promise(resolve => { port.onmessage = resolve })
        port.postMessage(new Uint8Array(320 * 180 * 1.5).fill(picture * 4))
        await taken
      }
      port.close()
      await askLink("stretches.done", { exportId, index: 0 })
    }, order.id)
    await expect.poll(async () => (await this.ask<{ status: string }[]>("exports.list")).map(({ status }) => status), { timeout: 30_000 }).toEqual(["Completed"])
  }
}

test.describe("with the video tools installed", () => {
  test.use({ before: INSTALLED_VIDEO_TOOLS_HOOK })
  /** Somebody speaks for a minute, over pictures. */
  const SAMPLE = join(import.meta.dirname, "..", "..", "packaging", "video-tools", "sample.mp4")

  const ffmpeg = async (home: string, args: readonly string[]) => {
    const { code, stderr } = await run({ file: join(TOOLS, "ffmpeg", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"), cwd: home, env: process.env, args: ["-v", "error", ...args] }, new AbortController().signal)
    expect(code, stderr).toBe(0)
  }

  /** Benevox's page in a Workbench with its tools, whose requests are watched from the start. */
  const openEditor = async (start: (env: Readonly<Record<string, string>>) => Promise<Workbench>, products: Products, chosen: string, env: Readonly<Record<string, string>>) => {
    products.benevox.member = "member"
    const { app, window } = await start({ ...env, WORKBENCH_FILE_WINDOW: chosen })
    await watchRequests(app)
    await products.serve(app, "benevox")
    await window.getByRole("button", { name: "Set up later" }).click()
    await window.getByRole("button", { name: "Benevox", exact: true }).click()
    await expect.poll(() => siteOf(app, products.benevox)?.getByRole("heading").textContent()).toBe("Product page")
    const site = siteOf(app, products.benevox)
    if (!site) throw new Error("Benevox has no view")
    return { app, page: await EditorPage.of(site, chosen) }
  }

  test("a recording that is added, cut and exported sends no picture and no sound anywhere, nor do the parts that are kept of it, and its pictures reach the engine through a port", async ({ computer, products, start }) => {
    const host = await VideoToolsHost.installed(computer.data)
    test.skip(host === undefined, "Needs the video tools of this computer: pnpm video-tools")
    if (!host) return
    const [recording, folder] = [join(computer.home, "first-cut.mp4"), join(computer.home, "Finished")]
    await ffmpeg(computer.home, ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:v", "libx264", "-c:a", "aac", recording])
    await mkdir(folder)
    const { app, page } = await openEditor(start, products, join(computer.home, "chosen"), host.env)

    const file = await page.pick(recording)
    expect(await page.read(`recording/${file}`)).toBeGreaterThan(10_000)
    const id = "0199f0d0-0000-7000-8000-0000000000e1"
    // The first second and the last one.
    await page.exportDrawn({
      id, folder: await page.folder(folder), stretches: [{ fromFrame: 0, toFrame: 60, key: SHOWN, frames: 60 }],
      sound: [{ recording: file, track: 0, startMs: 0, endMs: 1000, atMs: 0 }, { recording: file, track: 0, startMs: 2000, endMs: 3000, atMs: 1000 }],
    })
    expect((await readdir(folder)).toSorted()).toEqual(["My video.mp4", "My video.srt", "My video.vtt"])
    // Its pictures and its sound are kept for the next export, and no website gets at them.
    expect(await partFiles(computer.data)).toEqual(expect.arrayContaining([join(SHOWN.slice(0, 2), `${SHOWN}.h264`), expect.stringMatching(/\.aac$/)]))
    const nothing = { status: 404, bytes: 0 }
    expect(await page.readElsewhere(`recording/${file}`, `stretch/${id}/0?at=0`, `parts/${SHOWN}`, `parts/${SHOWN.slice(0, 2)}/${SHOWN}.h264`)).toEqual([nothing, nothing, nothing, nothing])
    expect(await sentAway(app)).toEqual([])
    await host.stop()
  })

  test("a camera, a picture, a clip and music that are added, a voice that is cleaned and the video of them all send no picture and no sound anywhere", async ({ computer, products, start }) => {
    const host = await VideoToolsHost.installed(computer.data)
    test.skip(host === undefined, "Needs the video tools of this computer: pnpm video-tools")
    if (!host) return
    const [recording, camera, picture, clip, song] = ["talk.mp4", "camera.mp4", "logo.png", "clip.mp4", "song.mp3"].map(name => join(computer.home, name)) as [string, string, string, string, string]
    const folder = join(computer.home, "Finished")
    const small = ["-vf", "scale=320:180", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac"]
    await ffmpeg(computer.home, ["-ss", "1", "-t", "40", "-i", SAMPLE, ...small, recording])
    await ffmpeg(computer.home, ["-t", "42", "-i", SAMPLE, ...small, camera])
    await ffmpeg(computer.home, ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", ...small, clip])
    await ffmpeg(computer.home, ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=1:duration=1", "-frames:v", "1", picture])
    await ffmpeg(computer.home, ["-f", "lavfi", "-i", "sine=frequency=330:duration=5", "-c:a", "libmp3lame", song])
    await mkdir(folder)
    const { app, page } = await openEditor(start, products, join(computer.home, "chosen"), host.env)

    const talk = await page.pick(recording)
    const [filmed, shown, laid, music] = [await page.pick(camera, "Camera"), await page.pick(picture, "PictureOrClip"), await page.pick(clip, "PictureOrClip"), await page.pick(song, "Music")]
    // The page reads each of them to draw it, to play it and to say how loud it is.
    for (const id of [talk, filmed, shown, laid, music]) expect(await page.read(`recording/${id}`)).toBeGreaterThan(1000)
    for (const id of [talk, filmed, laid, music]) expect(await page.read(`loudness/${id}/0`)).toBeGreaterThan(0)
    expect(await page.ask("camera.lineUp", { recording: talk, track: 0, camera: filmed })).toMatchObject({ isLinedUp: true })
    await expect.poll(async () => (await page.ask<{ isDone: boolean }>("voice.clean", { id: talk, track: 0, strength: "Medium" })).isDone, { timeout: 30_000 }).toBe(true)
    expect(await page.read(`voice/${talk}/0/Medium`)).toBeGreaterThan(10_000)

    // A picture of the look, which the page read at Benevox and streams here in pieces.
    const mark = await page.giveLookFile("mark.png", picture)
    expect(mark).toMatchObject({ ok: true, value: { kind: "Picture", id: shown, fileName: "logo.png" } })
    const lent = join(computer.home, "lent.mp3")
    await ffmpeg(computer.home, ["-f", "lavfi", "-i", "sine=frequency=880:duration=1", "-c:a", "libmp3lame", lent])
    const chime = await page.giveLookFile("chime.mp3", lent)
    expect(chime).toMatchObject({ ok: true, value: { kind: "Sound", fileName: "chime.mp3" } })
    if (chime.ok) expect(await page.read(`recording/${chime.value.id}`)).toBe((await readFile(lent)).length)

    await page.exportDrawn({
      id: "0199f0d0-0000-7000-8000-0000000000e2", folder: await page.folder(folder), files: [talk, filmed, shown, laid, music], loudness: { liftDb: 0, lufs: -14, peakDb: -1 },
      sound: [{ recording: talk, track: 0, cleaned: "Medium", startMs: 0, endMs: 2000, atMs: 0 }, ...[filmed, laid, music].map(id => ({ recording: id, track: 0, startMs: 0, endMs: 2000, atMs: 0 }))],
    })
    expect((await readdir(folder)).toSorted()).toEqual(["My video.mp4", "My video.srt", "My video.vtt"])
    expect(await sentAway(app)).toEqual([])
    await host.stop()
  })
})
