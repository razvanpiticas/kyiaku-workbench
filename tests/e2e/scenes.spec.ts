import { createHash, randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"

import type { ElectronApplication, Page } from "@playwright/test"

import { expect, siteOf, test } from "./workbench.ts"

const PROJECT = "0199f0d0-0000-7000-8000-000000000022"
const CODE = "window.fontWasReady = document.fonts.check('16px Letter');\nwindow.stick = function () {\n  for (;;) {}\n}"
const SHA = createHash("sha256").update(CODE).digest("hex")
const ROOT = join(import.meta.dirname, "../..")
const CLIP = join(ROOT, "packaging/video-tools/sample.mp4")
const FONT = join(ROOT, "apps/desktop/src/renderer/fonts/jetbrains-mono-400.woff2")
const TRIAL = process.env["WORKBENCH_SCENE_TRIAL"]
const REAL_DOCUMENT = process.env["WORKBENCH_SCENE_DOCUMENT"]
const SIGHT = process.env["WORKBENCH_SCENE_SIGHT"]
type Names = Record<string, { file: string } | { code: string }>

/** 500 different files of a project, each with its own address. The clip and font are real files that ship in this repository. */
async function prepare(data: string): Promise<Names> {
  const folder = join(data, "video")
  await mkdir(folder, { recursive: true })
  const names: Names = { "code/start.js": { code: SHA }, "missing.js": { file: randomUUID() } }
  const files: object[] = []
  const add = async (name: string, path: string, kind: string) => {
    const { mtimeMs, size } = await stat(path)
    const id = randomUUID()
    files.push({ id, name, kind, path, changedAtMs: mtimeMs, facts: { fingerprint: createHash("sha256").update(name).digest("hex"), sizeBytes: size } })
    names[name] = { file: id }
  }
  await add("letters.woff2", FONT, "Font")
  await add("short.mp4", CLIP, "Data")
  await add("cards/one image.png", join(ROOT, "packaging/resources/icon.png"), "Data")
  await Promise.all(Array.from({ length: 500 }, async (_, i) => {
    const path = join(folder, i + ".json")
    await writeFile(path, JSON.stringify(i))
    await add("values/" + i + ".json", path, "Data")
  }))
  await writeFile(join(folder, "scene-files.json"), JSON.stringify({ files, used: [] }))
  return names
}

/** The document around a scene supplies its fonts before it runs a script. Messages use the actual transferred port, even when a script never returns. */
const DOCUMENT = `<!doctype html><meta charset=utf-8><body><script>
addEventListener("message", async ({ ports: [port] }) => {
  if (!port) return
  const frame = document.createElement('iframe')
  frame.srcdoc = '<!doctype html><body></body>'
  await new Promise(done => { frame.onload = done; document.body.append(frame) })
  const inner = frame.contentWindow
  try {
    const font = await new inner.FontFace("Letter", "url(/letters.woff2)").load()
    inner.document.fonts.add(font)
    const script = inner.document.createElement('script')
    script.src = '/code/start.js'
    await new Promise((resolve, reject) => { script.onload = resolve; script.onerror = () => reject(new Error("No script")); inner.document.body.append(script) })
    port.onmessage = async ({ data: command }) => {
      if (command === 'loop') { port.postMessage('running'); inner.stick(); return }
      try { port.postMessage(await inner.eval(command)) }
      catch (error) { port.postMessage({ failed: String(error) }) }
    }
    port.postMessage({ root: location.href, ready: inner.fontWasReady })
  } catch (error) { port.postMessage({ failed: String(error) }) }
})
</script>`

const PAGE = `<h1>Scenes</h1><script>{
  const ask = async (name, input) => {
    const answer = JSON.parse(await kyiakuEditor.ask(JSON.stringify({ v: 1, do: name, with: input })))
    if (!answer.ok) throw new Error(JSON.stringify(answer.problem))
    return answer.value
  }
  const ports = new Map(), waiting = new Map()
  const ended = []
  kyiakuEditor.hear(event => {
    const { kind, id, why } = JSON.parse(event)
    if (kind === "scenes.ended") ended.push({ id, why })
  })
  const hear = port => new Promise(done => { port.onmessage = ({ data }) => {
    if (data.progress) return
    if (data.picture) {
      const { picture } = data
      const pen = new OffscreenCanvas(picture.width, picture.height).getContext("2d")
      pen.drawImage(picture, 0, 0)
      picture.close()
      done({ point: Array.from(pen.getImageData(20, 20, 1, 1).data), faults: data.faults })
    } else done(data)
  } })
  addEventListener("message", ({ data, ports: [port] }) => {
    if (data.kind !== "kyiakuEditor.programPort") return
    ports.set(data.id, port)
    waiting.get(data.id)(hear(port))
  })
  const ready = ask("hello", {}).then(hello => {
    if (!hello.abilities.includes("scenes") || typeof hello.hasChip !== "boolean") throw new Error("No scenes")
    return ask("page.knows", { abilities: ["scenes"] })
  })
  window.scenes = {
    ended,
    open: async input => {
      await ready
      const first = new Promise(done => waiting.set(input.id, done))
      const { missing } = await ask("scenes.open", input)
      return { missing, ...await first }
    },
    run: async (id, command) => {
      const port = ports.get(id)
      const answer = hear(port)
      port.postMessage(command)
      return answer
    },
    where: id => ask("scenes.where", { id }),
    asked: id => ask("scenes.asked", { id }),
    close: id => { ports.get(id).close(); waiting.delete(id); ports.delete(id); return ask("scenes.close", { id }) }
  }
}</script>`

interface Scenes {
  readonly ended: readonly { readonly id: string, readonly why: string }[]
  open(input: object): Promise<{ root: string, ready: boolean, missing: string[] }>
  run(id: string, command: string | object): Promise<unknown>
  where(id: string): Promise<unknown>
  asked(id: string): Promise<string[]>
  close(id: string): Promise<void>
}

interface TestPage extends Window { readonly scenes: Scenes }

async function open(page: Page, files: Names) {
  const id = randomUUID()
  const opened = await page.evaluate(input => (window as unknown as TestPage).scenes.open(input), { id, files, projectId: PROJECT, document: DOCUMENT })
  expect(opened).toMatchObject({ ready: true, missing: ["missing.js"] })
  return {
    ...opened, id,
    run: (command: string) => page.evaluate(({ id, command }) => (window as unknown as TestPage).scenes.run(id, command), { id, command }),
    where: () => page.evaluate(id => (window as unknown as TestPage).scenes.where(id), id),
    asked: () => page.evaluate(id => (window as unknown as TestPage).scenes.asked(id), id),
    close: () => page.evaluate(id => (window as unknown as TestPage).scenes.close(id), id),
  }
}

/** Cross-product trial with the actual document generated by the Benevox web client. */
async function realPage(site: Page, document: string, code: Map<string, string>) {
  const sources = {
    Moments: "piece.onMoment = ms => draw(ms/10)",
    Ticks: "function step(ms) { draw(Math.round(ms/10)); requestAnimationFrame(step) } requestAnimationFrame(step)",
    Steps: "piece.stepsASecond=50; piece.onStart = () => draw(0); piece.onStep = n => draw(n*2)",
  }
  for (const [plays, script] of Object.entries(sources)) {
    const markup = "<style>#box{position:absolute;inset:0;background:#112233}</style><div id=box></div><script>function draw(value){document.querySelector('#box').style.background='rgb('+value+' 100 200)'} " + script + "</script>"
    const sha = createHash("sha256").update(markup).digest("hex")
    code.set(sha, markup)
    const page = "scenes/test.html"
    const load = {
      page, base: "/scenes/", width: 640, height: 360, scale: 1, lengthMs: 3000, frameRate: 30, colours: { background: "#112233" },
      fonts: [], logos: { onLight: null, onDark: null }, isDark: true, values: {}, words: [], moments: {}, song: null, before: null, after: null,
      isForFile: false, plays: null, ticksASecond: 60, paths: [page], missing: [],
    }
    const at = (ms: number) => ({ ms, width: 640, height: 360, under: [], sound: { all: { loudness: 0 }, by: {} }, shutter: null, withinMs: null, apart: [], before: [], after: [] })
    const id = randomUUID()
    const input = { id, files: { [page]: { code: sha } }, projectId: PROJECT, document }
    let number = 0
    const ask = (command: object) => site.evaluate(({ id, command }) => (window as unknown as TestPage).scenes.run(id, command), { id, command: { number: ++number, ...command } })
    const start = () => site.evaluate(input => (window as unknown as TestPage).scenes.open(input), input)
    const close = () => site.evaluate(id => (window as unknown as TestPage).scenes.close(id), id)
    expect(await start()).toMatchObject({ isReady: true })
    expect(await ask({ load })).toMatchObject({ holds: { plays } })
    const first = await ask({ at: at(400) })
    console.log(plays, first)
    expect(first).toMatchObject({ point: [expect.any(Number), 100, 200, 255], faults: [] })
    expect(await ask({ at: at(1200) })).not.toEqual(first)
    if (plays === "Ticks") {
      await close()
      await start()
      await ask({ load })
    }
    expect(await ask({ at: at(400) })).toEqual(first)
    await close()
  }
}

/** Opt-in measurements on a built application. Exclude the large folder so that this measures windows rather than 150,000 disk accesses. */
async function turnover(app: ElectronApplication, site: Page, files: Names): Promise<void> {
  const scene = Object.fromEntries(Object.entries(files).filter(([name]) => !name.startsWith("values/")))
  const running = () => app.evaluate(({ app, webContents }) => {
    const windows = webContents.getAllWebContents().filter(view => view.getURL().startsWith("kyiaku-scene:"))
    const state = globalThis as { places?: Set<unknown> }
    state.places ??= new Set()
    for (const window of windows) state.places.add(window.session)
    const heldMb = Math.round(app.getAppMetrics().reduce((sum, entry) => sum + entry.memory.workingSetSize, 0) / 1024)
    return { windows: windows.length, sessions: state.places.size, heldMb }
  })
  const before = Date.now()
  console.log("Before opening", await running())
  for (let n = 1; n <= 300; n++) {
    const window = await open(site, scene)
    const current = await running()
    if (n % 50 === 0) console.log(n, current, "elapsed ms", Date.now() - before)
    expect(current.windows).toBe(1)
    expect(current.sessions).toBeLessThan(8)
    await window.close()
  }
  const after = await running()
  console.log("After closing", after)
  expect(after.windows).toBe(0)
}

/** End only the private process that belongs to the test's own, freshly opened window. */
async function end(app: ElectronApplication, root: string, bySystem: boolean) {
  await app.evaluate(({ webContents }, { root, bySystem }) => {
    const views = webContents.getAllWebContents()
    const window = views.find(view => view.getURL() === root)
    if (!window || !root.startsWith("kyiaku-scene://")) throw new Error("Missing scene")
    const pid = window.getOSProcessId()
    if (pid <= 0 || views.some(view => view !== window && view.getOSProcessId() === pid)) throw new Error("No private renderer")
    if (bySystem) process.kill(pid, "SIGKILL")
    else window.forcefullyCrashRenderer()
  }, { root, bySystem })
}

/** Force the low-memory branch of the isolated application without starving the other applications on the test computer. */
async function pressure(app: ElectronApplication, root: string) {
  await app.evaluate(({ app, webContents }, root) => {
    const target = webContents.getAllWebContents().find(view => view.getURL() === root)
    if (!target) throw new Error("Missing scene")
    const pid = target.getOSProcessId()
    const os = process.getBuiltinModule("node:os")
    const module = process.getBuiltinModule("node:module")
    const normal = os.freemem
    const metrics = app.getAppMetrics.bind(app)
    os.freemem = () => 1
    module.syncBuiltinESMExports()
    app.getAppMetrics = () => {
      const current = metrics()
      for (const entry of current) if (entry.pid === pid) entry.memory.workingSetSize = os.totalmem() / 1024
      return current
    }
    target.once("destroyed", () => {
      app.getAppMetrics = metrics
      os.freemem = normal
      module.syncBuiltinESMExports()
    })
  }, root)
}

/** The five ways in which the trial asks a window to end. The other end of the port must stay alive and keep drawing. */
async function endurance(app: ElectronApplication, site: Page, files: Names): Promise<void> {
  // Model a 16 GB machine with the current free memory. On a shared computer the real 1/8 gate can otherwise refuse a third window.
  await app.evaluate(() => {
    const os = process.getBuiltinModule("node:os")
    if (os.freemem() < 2 * 1024 ** 3) throw new Error("Too little actual memory for the eight-window trial")
    Object.assign(os, { totalmem: () => 16 * 1024 ** 3 })
    process.getBuiltinModule("node:module").syncBuiltinESMExports()
  })
  const names = Object.fromEntries(Object.entries(files).filter(([name]) => !name.startsWith("values/")))
  const scenes = await Promise.all(Array.from({ length: 8 }, () => open(site, names)))
  const [normal, looping, heavy, crashed, stopped, other] = scenes
  if (!normal || !looping || !heavy || !crashed || !stopped || !other) throw new Error("Eight windows were not opened")
  const began = Date.now()
  const hears = async (id: string, why: string) => {
    await expect.poll(() => site.evaluate(() => (window as unknown as TestPage).scenes.ended)).toContainEqual({ id, why })
    expect(await other.run("2 + 2")).toBe(4)
  }
  await normal.close()
  expect(await looping.run("loop")).toBe("running")
  await looping.close()
  await pressure(app, heavy.root)
  await hears(heavy.id, "TookTooMuch")
  await end(app, crashed.root, false)
  await hears(crashed.id, "Crashed")
  await end(app, stopped.root, true)
  await hears(stopped.id, "Crashed")
  // Keep eight windows active for the remainder of the trial.
  const still = [...scenes.slice(5), ...await Promise.all(Array.from({ length: 5 }, () => open(site, names)))]
  let pictures = 0
  while (Date.now() - began < 5 * 60_000) {
    const drawn = await Promise.all(still.map(window => window.run("new Promise(done => {const paper = new OffscreenCanvas(320,180).getContext('2d'); let n=0; function draw(){paper.fillRect(n,0,10,10); if(++n===60)done(n);else requestAnimationFrame(draw)} draw()})")))
    for (const count of drawn) expect(count).toBe(60)
    pictures += 60 * still.length
  }
  for (const window of still) await window.close()
  console.log("Five exits survived", { pictures, elapsedMs: Date.now() - began })
}

test("a scene sees just its folder with a font, a range, and 500 files, and another draws after a loop is closed", async ({ products, computer, start }) => {
  if (TRIAL || SIGHT) test.setTimeout(15 * 60_000)
  const files = await prepare(computer.data)
  const { benevox } = products
  benevox.member = "member"
  benevox.page = PAGE
  const ordinary = benevox.answer.bind(benevox)
  const code = new Map([[SHA, CODE]])
  if (SIGHT) {
    benevox.page = await readFile(join(SIGHT, "index.html"), "utf8")
    for (const sha of await readdir(join(SIGHT, "codes"))) code.set(sha, await readFile(join(SIGHT, "codes", sha), "utf8"))
  }
  let downloads = 0
  benevox.answer = (method, url, body, authorization) => {
    const source = code.get(url.split("/").at(-1) ?? "")
    if (method === "GET" && source && url.includes("/edit-projects/" + PROJECT + "/code/") && authorization?.startsWith("Bearer ")) {
      downloads++
      return Promise.resolve({ body: source, headers: { "content-type": "text/plain" } })
    }
    return ordinary(method, url, body, authorization)
  }
  const { app, window: shell } = await start({}, TRIAL === "no-chip" ? ["--disable-gpu"] : [])
  await products.serve(app, "benevox")
  await shell.getByRole("button", { name: "Set up later" }).click()
  await shell.getByRole("button", { name: "Benevox", exact: true }).click()
  if (SIGHT) await expect.poll(() => siteOf(app, benevox)?.evaluate(() => "runSight" in window)).toBe(true)
  else await expect.poll(() => siteOf(app, benevox)?.getByRole("heading").textContent()).toBe("Scenes")
  const site = siteOf(app, benevox)
  if (!site) throw new Error("Benevox has no view")
  if (SIGHT) {
    site.on("console", event => { if (["warning", "error"].includes(event.type())) console.log(event.type(), event.text()) })
    site.on("pageerror", error => console.log(error.message))
    type SightTrial = { runSight(project: string): Promise<{ pixels: number[][], moments: unknown[], findings: unknown[] }> }
    const result = await site.evaluate(project => (window as unknown as SightTrial).runSight(project), PROJECT)
    console.log("Benevox sight", JSON.stringify(result))
    const expected = [[40, 100, 200, 255], [120, 100, 200, 255], [40, 100, 200, 255]]
    expect(result.pixels).toHaveLength(expected.length)
    for (const [i, values] of expected.entries()) for (const [j, value] of values.entries()) {
      expect(Math.abs((result.pixels[i]?.[j] ?? -255) - value)).toBeLessThanOrEqual(3)
    }
    expect(result.moments).toMatchObject([{ atMs: 400, scene: "Clock", picture: 0 }, { atMs: 1200, picture: 1 }, { atMs: 400, picture: 2 }])
    expect(Array.isArray(result.findings)).toBe(true)
    return
  }
  if (REAL_DOCUMENT) return realPage(site, await readFile(REAL_DOCUMENT, "utf8"), code)
  if (TRIAL === "turnover") return turnover(app, site, files)
  if (TRIAL === "endurance") return endurance(app, site, files)
  const first = await open(site, files)
  if (TRIAL === "no-chip") {
    const flags = await app.evaluate(({ app }) => app.getGPUFeatureStatus())
    const graphics = await first.run("(async () => { const gl = new OffscreenCanvas(2, 2).getContext('webgl2'); return {gl: Boolean(gl), float: Boolean(gl?.getExtension('EXT_color_buffer_float')), gpu: Boolean(await navigator.gpu?.requestAdapter({forceFallbackAdapter:true}))} })()")
    console.log("Software graphics", { flags, graphics })
    expect(graphics).toMatchObject({ gl: true, float: true })
  }
  const second = await open(site, files)
  expect(first.root).not.toBe(second.root)
  expect(downloads).toBe(1)

  const all = await first.run("Promise.all(Array.from({length:500}, (_, i) => fetch('/values/'+i+'.json').then(r=>r.json())))")
  expect(all).toEqual(Array.from({ length: 500 }, (_, i) => i))
  expect(await first.run("fetch('/short.mp4', {headers:{range:'bytes=42-68'}}).then(async r=>[r.status, r.headers.get('content-type'), Array.from(new Uint8Array(await r.arrayBuffer()))])")).toEqual([206, "video/mp4", [...(await readFile(CLIP)).subarray(42, 69)]])
  expect(await first.run("Promise.all(['missing.js', 'scene-files.json','../../windows/win.ini'].map(name=>fetch(name).then(r=>r.status)))")).toEqual([404, 404, 404])
  // An image created in an inner frame can be absent from the outer page's performance entries.
  expect(await first.run("(async () => { const image = new Image(); image.src='/cards/one%20image.png?v=2'; await image.decode(); return image.naturalWidth })()")).toBeGreaterThan(0)
  const requested = await first.asked()
  expect([...requested].sort()).toEqual(Object.keys(files).sort())
  expect(await second.asked()).toEqual(["letters.woff2", "code/start.js"])
  expect(await first.run("fetch('/values/1.json?again').then(r=>r.json())")).toBe(1)
  expect(await first.asked()).toEqual(requested)
  expect(await first.run("[typeof require, typeof process, typeof kyiakuEditor, window.open('about:blank')]")).toEqual(["undefined", "undefined", "undefined", null])

  const reached: string[] = []
  const server = createServer((request, response) => {
    reached.push(request.url ?? "")
    response.end("here")
  }).listen(0, "127.0.0.1")
  try {
    await once(server, "listening")
    const net = "http://127.0.0.1:" + (server.address() as AddressInfo).port
    for (const url of [net, "file:///C:/Windows/win.ini", second.root + "values/1.json"]) {
      expect(await first.run("fetch(" + JSON.stringify(url) + ").then(()=>'came', ()=>'refused')")).toBe("refused")
    }
    expect(reached).toEqual([])
  } finally {
    server.close()
  }
  const renderer = await app.evaluate(({ webContents }, root) =>
    webContents.getAllWebContents().find(view => view.getURL() === root)?.getOSProcessId() ?? 0, first.root)
  expect(renderer).toBeGreaterThan(0)
  expect(await first.run("loop")).toBe("running")
  expect(await first.where()).toEqual({ path: "code/start.js", line: 3 })
  await first.close()
  // A destroyed WebContents disappears from Electron's list immediately. Check its process with signal zero.
  await expect.poll(() => {
    try {
      process.kill(renderer, 0)
      return false
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return true
      throw error
    }
  }).toBe(true)
  expect(await first.asked()).toEqual([])
  expect(await second.run("1 + 1")).toBe(2)
  await second.close()
  const next = await open(site, files)
  expect(await next.run("(() => {const canvas = new OffscreenCanvas(2, 2), pen = canvas.getContext('2d'); pen.fillStyle='#ff8811'; pen.fillRect(0,0,2,2); return Array.from(pen.getImageData(0,0,1,1).data)})()")).toEqual([255, 136, 17, 255])
  await next.close()
  expect(downloads).toBe(1)
})
