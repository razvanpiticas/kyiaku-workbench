import { createSocket } from "node:dgram"
import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

import type { ElectronApplication, Page } from "@playwright/test"

import { expect, siteOf, test, type Products, type Workbench } from "./workbench.ts"

/**
 * What stands in for Benevox's own document of these windows: it runs the program that comes over the port in a frame of its
 * own, and paints its HTML with Chromium's way for that, as the real one does.
 */
const DOCUMENT = String.raw`<!doctype html><meta charset="utf-8"><style>html,body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><script>
const INNER = "<!doctype html><style>html,body{margin:0;background:transparent}</style><canvas id='sheet' width='320' height='180' style='width:320px;height:180px' layoutsubtree content='drawable'><div id='box' style='position:relative;width:320px;height:180px;contain:strict' drawable></div></canvas>"
addEventListener("message", async ({ ports: [port] }) => {
  if (!port) return
  const frame = document.createElement("iframe")
  frame.srcdoc = INNER
  await new Promise(done => { frame.onload = done; document.body.append(frame) })
  const { contentWindow: inner, contentDocument: page } = frame
  const [sheet, box] = [page.getElementById("sheet"), page.getElementById("box")]
  let isPainted = null
  sheet.addEventListener("paint", () => {
    const paper = sheet.getContext("2d")
    try { paper.reset(); (paper.drawElementImage ?? paper.drawElement).call(paper, box, 0, 0) } catch (error) { if (/paint record/.test(String(error))) return sheet.requestPaint(); throw error }
    isPainted?.()
  })
  port.onmessage = async ({ data: { html, code } }) => {
    if (html !== undefined) box.innerHTML = html
    if (code !== undefined) { port.postMessage({ said: await inner.eval(code).then(String, String) }); return }
    const whole = box.querySelector("canvas")
    if (!whole) await new Promise(done => { isPainted = done; sheet.requestPaint() })
    const picture = await createImageBitmap(whole ?? sheet)
    port.postMessage({ picture }, [picture])
  }
  port.postMessage({ isReady: true })
})
</script>`

/** What the page of Benevox does with such a window, in the test's words. */
const PAGE = `<h1>Projects</h1><script>{
  const ask = (name, input) => kyiakuEditor.ask(JSON.stringify({ v: 1, do: name, with: input })).then(JSON.parse)
  const [ports, hello, ended] = [new Map(), ask("hello", {}), []]
  addEventListener("message", ({ data, ports: [port] }) => { if (data.kind === "kyiakuEditor.programPort") ports.set(data.id, port) })
  kyiakuEditor.hear(event => { const { kind, why } = JSON.parse(event); if (kind === "programs.ended") ended.push(why) })
  const answerOf = port => new Promise(done => { port.onmessage = ({ data }) => done(data) })
  window.programs = {
    ended,
    open: async document => {
      await hello
      const id = crypto.randomUUID()
      const { ok, problem } = await ask("programs.open", { id, document })
      if (!ok) return problem.code
      while (!ports.has(id)) await new Promise(done => setTimeout(done, 5))
      await answerOf(ports.get(id))
      return id
    },
    ask: async (id, question) => {
      const answer = answerOf(ports.get(id))
      ports.get(id).postMessage(question)
      const { said, picture } = await answer
      if (!picture) return said
      const paper = new OffscreenCanvas(picture.width, picture.height).getContext("2d")
      paper.drawImage(picture, 0, 0)
      const points = paper.getImageData(0, 0, picture.width, picture.height).data
      return [[10, 10], [160, 90]].map(([x, y]) => points.slice((y * picture.width + x) * 4, (y * picture.width + x) * 4 + 4).join())
    },
    close: id => ask("programs.close", { id }),
  }
}</script>`

interface Programs {
  readonly ended: string[]
  open(document: string): Promise<string>
  ask(id: string, question: object): Promise<string | string[]>
  close(id: string): Promise<unknown>
}

const inPage = { open: (document: string) => (window as unknown as { programs: Programs }).programs.open(document), ask: ([id, question]: [string, object]) => (window as unknown as { programs: Programs }).programs.ask(id, question), close: (id: string) => (window as unknown as { programs: Programs }).programs.close(id) }

/** Benevox's page in Workbench, which nobody sees. */
async function hiddenSite({ products, start }: { products: Products, start: () => Promise<Workbench> }): Promise<{ readonly app: ElectronApplication, readonly site: Page }> {
  products.benevox.member = "member"
  products.benevox.page = PAGE
  const { app, window } = await start()
  await products.serve(app, "benevox")
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Benevox", exact: true }).click()
  await expect.poll(() => siteOf(app, products.benevox)?.getByRole("heading").textContent()).toBe("Projects")
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.minimize())
  const site = siteOf(app, products.benevox)
  if (!site) throw new Error("Benevox has no view")
  return { app, site }
}

const windowsOf = (app: ElectronApplication) => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(contents => contents.getURL().startsWith("kyiaku-program:")).length)

/** Ends the process of the first page there through the system. A crash by Electron waits on Linux until the system has written down the page's memory. */
async function endPageAt(app: ElectronApplication, address: string): Promise<void> {
  const program = await app.evaluate(({ webContents }, start) => webContents.getAllWebContents().find(contents => contents.getURL().startsWith(start))?.getOSProcessId(), address)
  if (!program) throw new Error(`No page at ${address}`)
  process.kill(program, "SIGKILL")
}

const HTML = "<div style=\"position:absolute;inset:0;background:rgb(200 30 20)\"></div><div style=\"position:absolute;left:100px;top:50px;width:120px;height:80px;background:rgb(20 30 200)\"></div>"
const CANVAS = "<canvas width=\"320\" height=\"180\"></canvas>"
const ON_CANVAS = "(async () => { const paper = document.querySelector('#box canvas').getContext('2d'); paper.fillStyle = 'rgb(20 200 30)'; paper.fillRect(100, 50, 120, 80) })()"

test("a program draws the same picture twice in a window that nobody sees, while Benevox is hidden and Workbench minimised, and goes with its page, also when that crashes", async ({ products, start }) => {
  const { app, site } = await hiddenSite({ products, start })
  const id = await site.evaluate(inPage.open, DOCUMENT)
  for (let time = 0; time < 2; time += 1) expect(await site.evaluate(inPage.ask, [id, { html: HTML }] as [string, object])).toEqual(["200,30,20,255", "20,30,200,255"])
  expect(await site.evaluate(inPage.ask, [id, { html: CANVAS, code: ON_CANVAS }] as [string, object])).toBe("undefined")
  for (let time = 0; time < 2; time += 1) expect(await site.evaluate(inPage.ask, [id, {}] as [string, object])).toEqual(["0,0,0,0", "20,200,30,255"])

  expect(await windowsOf(app)).toBe(1)
  await site.reload()
  await expect.poll(() => windowsOf(app)).toBe(0)

  // A page that crashed closes nothing itself, and stays as it is until somebody loads it again.
  await site.evaluate(inPage.open, DOCUMENT)
  expect(await windowsOf(app)).toBe(1)
  await endPageAt(app, site.url())
  await expect.poll(() => windowsOf(app)).toBe(0)
})

test("a program reaches nothing outside its window, and one that never ends is closed while the others go on", async ({ products, start }) => {
  const reached: string[] = []
  const spy = createServer((request, response) => {
    reached.push(request.url ?? "")
    response.end("here")
  }).listen(0, "127.0.0.1")
  const listener = createSocket("udp4").on("message", () => reached.push("udp"))
  listener.bind(0, "127.0.0.1")
  await Promise.all([once(spy, "listening"), once(listener, "listening")])
  const at = `http://127.0.0.1:${(spy.address() as AddressInfo).port}`
  const { app, site } = await hiddenSite({ products, start })
  // Without a policy of its own, which Benevox's document has besides.
  const tries: Record<string, string> = {
    fetch: `fetch("${at}/fetch").then(() => "came", () => "refused")`,
    rtc: `(async () => { const line = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${listener.address().port}" }] }); line.createDataChannel("x"); await line.setLocalDescription(await line.createOffer()); await new Promise(done => { line.onicegatheringstatechange = () => { if (line.iceGatheringState === "complete") done() } }); return "gathered" })()`,
    link: `(async () => { const link = document.createElement("a"); link.href = "${at}/link"; document.body.append(link); link.click(); return "pressed" })()`,
    form: `(async () => { const form = document.createElement("form"); form.action = "${at}/form"; document.body.append(form); form.submit(); return "sent" })()`,
    opened: `(async () => String(window.open("${at}/opened")))()`,
    frame: `(async () => { const frame = document.createElement("iframe"); frame.src = "${at}/frame"; document.body.append(frame); await new Promise(done => { frame.onload = done; frame.onerror = done }); return "there" })()`,
    file: "fetch(\"file:///C:/Windows/win.ini\").then(() => \"came\", () => \"refused\")",
    top: `(async () => { top.location.href = "${at}/top"; return "asked" })()`,
  }
  for (const [name, code] of Object.entries(tries)) {
    const id = await site.evaluate(inPage.open, DOCUMENT)
    const said = await Promise.race([site.evaluate(inPage.ask, [id, { code }] as [string, object]), new Promise(resolve => setTimeout(resolve, 1500, "silent"))])
    if (name === "fetch" || name === "file") expect(said).toBe("refused")
    if (name === "opened") expect(said).toBe("null")
    await site.evaluate(inPage.close, id)
  }
  expect(reached).toEqual([])
  await expect.poll(() => windowsOf(app)).toBe(0)

  const stuck = await site.evaluate(inPage.open, DOCUMENT)
  const renderer = await app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().find(view => view.getURL().startsWith("kyiaku-program:"))?.getOSProcessId() ?? 0)
  expect(renderer).toBeGreaterThan(0)
  const others = await Promise.all(Array.from({ length: 7 }, () => site.evaluate(inPage.open, DOCUMENT)))
  expect(await site.evaluate(inPage.open, DOCUMENT)).toBe("NoRoom")
  void site.evaluate(inPage.ask, [stuck, { code: "for (;;) {}" }] as [string, object]).catch(() => undefined)
  expect(await site.evaluate(inPage.ask, [others[0] ?? "", { html: HTML }] as [string, object])).toEqual(["200,30,20,255", "20,30,200,255"])
  await site.evaluate(inPage.close, stuck)
  await expect.poll(() => windowsOf(app)).toBe(7)
  // Closing a window must also end its looping renderer.
  await expect.poll(() => {
    try {
      process.kill(renderer, 0)
      return false
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return true
      throw error
    }
  }).toBe(true)
  // It ends without anybody closing it, and the page hears of it.
  await endPageAt(app, "kyiaku-program:")
  await expect.poll(() => site.evaluate(() => (window as unknown as { programs: Programs }).programs.ended)).toEqual(["Crashed"])
  spy.close()
  listener.close()
})
