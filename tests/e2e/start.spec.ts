import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"

import { expect, test } from "./workbench.ts"

const fixture = (name: string) => join(import.meta.dirname, "..", "fixtures", name)

test.describe("a page without input", () => {
  test.use({ before: fixture("deaf-page.mjs") })

  test("#1 a window whose page gets no input loads it again before it shows a control", async ({ computer, start }) => {
    const { window } = await start({ DEAF_PAGES: "1" })
    await window.getByRole("radio", { name: "Codex" }).click()
    await expect(window.getByRole("radio", { name: "Codex" })).toBeChecked()
    expect(await computer.settings()).toMatchObject({ selected: { agent: "codex" } })
  })

  test("#1 a window that never gets input still shows itself", async ({ start }) => {
    const { app, window } = await start({ DEAF_PAGES: "100" })
    await expect(window.getByRole("heading", { name: "Set up your workspace" })).toBeVisible()
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(true)
  })
})

test.describe("the spell checker", () => {
  test.use({ before: fixture("spell-check.mjs") })

  test("#1 #12 a start asks nobody for a dictionary, and only a product site gets one", async ({ start }) => {
    const asked: string[] = []
    // Answers nothing, so nothing leaves this computer.
    const proxy = createServer().on("connect", ({ url = "" }, socket) => {
      asked.push(url)
      socket.destroy()
    }).listen(0, "127.0.0.1")
    try {
      await once(proxy, "listening")
      const { window } = await start({ SPELL_CHECK_PROXY: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` })
      await window.getByRole("button", { name: "Set up later" }).click()
      await expect(window.getByRole("button", { name: "Sign in to Fuseki" })).toBeVisible()
      expect(asked).toEqual([])
      await window.getByRole("button", { name: "Sign in to Fuseki" }).click()
      await expect.poll(() => asked).toEqual(expect.arrayContaining(["fuseki.dev:443", "redirector.gvt1.com:443"]))
      // Anything that the start asked for late would be here too.
      expect(asked.filter(address => address !== "fuseki.dev:443")).toEqual(["redirector.gvt1.com:443"])
    } finally {
      proxy.close()
    }
  })
})
