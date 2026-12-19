import { createServer } from "node:net"

import { expect, test, vi } from "vitest"

import { BrowserSignIn, PortInUse, SignInOpen } from "./browser-answer.ts"

/** A port that was free a moment ago. */
function freePort(): Promise<number> {
  return new Promise(resolve => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address()
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0))
    })
  })
}

async function waiting(signal = new AbortController().signal) {
  const callback = `http://127.0.0.1:${await freePort()}/callback`
  const browser = new BrowserSignIn()
  const opened = Promise.withResolvers<true>()
  const answer = browser.wait({ callback, state: "right" }, () => {
    opened.resolve(true)
    return Promise.resolve()
  }, signal)
  await Promise.race([opened.promise, answer])
  return { callback, browser, answer }
}

test("only the exact address with the expected state is an answer", async () => {
  const { callback, answer } = await waiting()
  const origin = new URL(callback).origin
  for (const [url, init] of [
    [`${callback}?state=wrong&code=1`], [`${callback}?code=1`], [`${origin}/?state=right&code=1`],
    [`${callback}?state=right&code=1`, { method: "POST" }],
  ] as [string, RequestInit?][]) {
    expect((await fetch(url, init)).status).toBe(404)
  }
  const page = await fetch(`${callback}?state=right&code=2`)
  expect(page.status).toBe(200)
  expect(await page.text()).toContain("You can close this page and return to Workbench.")
  expect((await answer).get("code")).toBe("2")
  await expect(fetch(`${callback}?state=right&code=3`)).rejects.toThrow()
})

test("one sign-in waits at a time, and cancelling frees the port", async () => {
  const controller = new AbortController()
  const { callback, browser, answer } = await waiting(controller.signal)
  const open = vi.fn(() => Promise.resolve())
  await expect(browser.wait({ callback, state: "other" }, open, new AbortController().signal)).rejects.toThrow(SignInOpen)
  await expect(new BrowserSignIn().wait({ callback, state: "other" }, open, new AbortController().signal)).rejects.toThrow(PortInUse)
  expect(open).not.toHaveBeenCalled()
  controller.abort(new Error("cancelled"))
  await expect(answer).rejects.toThrow("cancelled")
  await vi.waitFor(() => expect(fetch(callback)).rejects.toThrow())
})
