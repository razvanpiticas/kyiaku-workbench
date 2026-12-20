import { expect, test } from "vitest"

import type { SiteConnection, SiteFrame } from "./site-connection.ts"
import { SiteWorld } from "./site-world.ts"

interface Counter { count(by: number): void }

/** A page that answers one round trip at a time, and keeps what ran in it. */
class FakePage implements Pick<SiteConnection, "frame" | "send" | "listen" | "release"> {
  loader = "first"
  readonly ran: string[] = []
  #failing = false
  #trips = 0
  #reached: { readonly trips: number, readonly resolve: () => void } | undefined

  failOnce(): void {
    this.#failing = true
  }

  /** Resolves as soon as this many round trips are over. */
  after(trips: number): Promise<void> {
    if (this.#trips >= trips) return Promise.resolve()
    return new Promise(resolve => { this.#reached = { trips, resolve } })
  }

  async frame(_user: object, signal: AbortSignal): Promise<SiteFrame> {
    const { loader } = this
    await this.#trip(signal)
    return { id: "frame", loader, url: "https://fuseki.dev/", mimeType: "text/html" }
  }

  async send(_user: object, method: string, params: { readonly expression?: string }, signal: AbortSignal): Promise<unknown> {
    await this.#trip(signal)
    if (method === "Page.createIsolatedWorld") return { executionContextId: 7 }
    const failed = this.#failing
    this.#failing = false
    this.ran.push(params.expression?.startsWith("world.") ? params.expression : "install")
    return { result: {}, ...(failed && { exceptionDetails: {} }) }
  }

  listen(): () => void {
    return () => undefined
  }

  release(): void {}

  async #trip(signal: AbortSignal): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 1))
    this.#trips += 1
    if (this.#trips === this.#reached?.trips) this.#reached.resolve()
    signal.throwIfAborted()
  }
}

const open = () => {
  const page = new FakePage()
  return { page, world: new SiteWorld<Counter>({ connection: page as unknown as SiteConnection, name: "world", install: () => undefined }) }
}
const { signal } = new AbortController()

test.each([0, 1, 2, 3])("two calls that overlap by %i round trips share one script, in the order they came", async trips => {
  const { page, world } = open()
  const first = world.run("count", [1], signal)
  await page.after(trips)
  await Promise.all([first, world.run("count", [2], signal)])
  expect(page.ran).toEqual(["install", "world.count(1)", "world.count(2)"])
})

test("every new document gets the script again, and a call that failed or was given up holds up none after it", async () => {
  const { page, world } = open()
  page.failOnce()
  const broken = world.run("count", [1], signal)
  const given = new AbortController()
  const late = world.run("count", [2], given.signal)
  const next = world.run("count", [3], signal)
  given.abort(new Error("given up"))
  await expect(late).rejects.toThrow("given up")
  await expect(broken).rejects.toThrow("The page script failed")
  await next
  page.loader = "second"
  await world.run("count", [4], signal)
  expect(page.ran).toEqual(["install", "install", "world.count(3)", "install", "world.count(4)"])
})
