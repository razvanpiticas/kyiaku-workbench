import { readFile, writeFile } from "node:fs/promises"

import type { ElectronApplication, Page } from "@playwright/test"
import { fingerprintOf } from "@workbench/video-engine/fingerprint"

import { expect } from "./workbench.ts"

/** Every request of every browser storage of the program, with how much it sent. */
export const watchRequests = (app: ElectronApplication) => app.evaluate(({ app: program, session }) => {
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
export const sentAway = async (app: ElectronApplication) => {
  const sent = await app.evaluate(() => (globalThis as unknown as { sentRequests(): { url: string, bytes: number }[] }).sentRequests())
  expect(sent.some(({ url }) => url.startsWith("https://"))).toBe(true)
  return sent.filter(({ bytes }) => bytes > 0)
}

/** Works with the link as Benevox's own page does. */
export class EditorPage {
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
