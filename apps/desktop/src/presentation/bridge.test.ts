import { duplexPair } from "node:stream"

import { Client } from "@modelcontextprotocol/client"
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio"
import { VIDEO_ACTION } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { Bridge } from "./bridge.ts"

test("an agent hears of videos only where the product that edits them offers its own tools", async () => {
  let isOffered = false
  const run = vi.fn(() => Promise.resolve({ ok: true, value: {} }))
  let changed: () => void = () => undefined
  const bridge = new Bridge({
    version: "1", failed: vi.fn(), pages: { close: () => Promise.resolve(), run }, compare: {}, lists: {}, questions: {},
    videos: { isOffered: () => Promise.resolve(isOffered), watch: (watcher: () => void) => {
      changed = watcher
      return () => undefined
    }, pageRefusal: (steps: { action: string }[]) => steps.some(({ action }) => action === "click") ? "They left it." : undefined },
  } as unknown as ConstructorParameters<typeof Bridge>[0])
  /** An agent at the session's own server, over the same bytes as a real one. */
  const connect = async () => {
    const [near, far] = duplexPair()
    bridge.serve(far)
    const client = new Client({ name: "agent", version: "1" })
    const heard = vi.fn()
    client.setNotificationHandler("notifications/tools/list_changed", heard)
    await client.connect(new StdioServerTransport(near, near))
    return { client, heard, names: async () => (await client.listTools()).tools.map(({ name }) => name) }
  }
  const videoTools = Object.values(VIDEO_ACTION)

  const { client, heard, names } = await connect()
  expect(client.getInstructions()).not.toContain(VIDEO_ACTION.export)
  expect((await names()).filter(name => (videoTools as string[]).includes(name))).toEqual([])
  isOffered = true
  changed()
  await vi.waitFor(() => expect(heard).toHaveBeenCalled())
  expect(await names()).toEqual(expect.arrayContaining(videoTools))
  expect((await connect()).client.getInstructions()).toContain(VIDEO_ACTION.export)
  // An agent whose project the member left points things out to them, and leads them nowhere.
  const [click, mark] = await Promise.all([client.callTool({ name: "click", arguments: { name: "My video" } }), client.callTool({ name: "mark", arguments: { name: "My video", style: "outline" } })])
  expect([click.isError, click.content, mark.isError, run.mock.calls.length]).toEqual([true, [{ type: "text", text: "They left it." }], undefined, 1])
  await bridge.close()
})
