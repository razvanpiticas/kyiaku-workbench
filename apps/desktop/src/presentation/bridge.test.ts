import { duplexPair } from "node:stream"

import { Client } from "@modelcontextprotocol/client"
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio"
import { VIDEO_ACTION } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { Bridge } from "./bridge.ts"

test("an agent hears of videos only where the product that edits them offers its own tools", async () => {
  let isOffered = false
  let changed: () => void = () => undefined
  const bridge = new Bridge({
    version: "1", failed: vi.fn(), pages: { close: () => Promise.resolve() }, compare: {}, lists: {}, questions: {},
    videos: { isOffered: () => Promise.resolve(isOffered), watch: (watcher: () => void) => {
      changed = watcher
      return () => undefined
    } },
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
  await bridge.close()
})
