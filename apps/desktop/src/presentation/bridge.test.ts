import { duplexPair } from "node:stream"

import { Client } from "@modelcontextprotocol/client"
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio"
import { VIDEO_ACTION } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { Bridge } from "./bridge.ts"

test("a caller waiting for a long video tool gets elapsed seconds when it requests progress", async () => {
  const started = Promise.withResolvers<undefined>()
  const done = Promise.withResolvers<undefined>()
  const bridge = new Bridge({
    version: "1", failed: vi.fn(), pages: { close: () => Promise.resolve() }, compare: {}, lists: {}, questions: {},
    videos: {
      isOffered: () => Promise.resolve(true), watch: () => () => undefined,
      put: async () => {
        started.resolve(undefined)
        await done.promise
        return { ok: true, value: {} }
      },
    },
  } as unknown as ConstructorParameters<typeof Bridge>[0])
  const [near, far] = duplexPair()
  bridge.serve(far)
  const client = new Client({ name: "agent", version: "1" })
  await client.connect(new StdioServerTransport(near, near))
  const input = {
    projectId: "11111111-1111-4111-8111-111111111111", runId: "22222222-2222-4222-8222-222222222222", from: ["C:\\mine\\scenes"],
  }
  const onprogress = vi.fn()
  vi.useFakeTimers({ toFake: ["performance", "setInterval", "clearInterval"] })
  try {
    const answer = client.request({ method: "tools/call", params: { name: VIDEO_ACTION.put, arguments: input } }, { onprogress, resetTimeoutOnProgress: true })
    await started.promise
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => expect(onprogress).toHaveBeenCalledTimes(2))
    expect(onprogress.mock.calls.map(call => call[0].progress)).toEqual([15, 30])
    done.resolve(undefined)
    await answer
    await vi.advanceTimersByTimeAsync(30_000)
    expect(onprogress).toHaveBeenCalledTimes(2)
  } finally {
    done.resolve(undefined)
    vi.useRealTimers()
    await client.close()
    await bridge.close()
  }
})

test("an agent hears of videos only where the product that edits them offers its own tools", async () => {
  let isOffered = false
  const run = vi.fn(() => Promise.resolve({ ok: true, value: {} }))
  const put = vi.fn(() => Promise.resolve({ ok: true, value: { files: [], refused: [], gone: ["old.html"] } }))
  let changed: () => void = () => undefined
  const bridge = new Bridge({
    version: "1", failed: vi.fn(), pages: { close: () => Promise.resolve(), run }, compare: {}, lists: {}, questions: {},
    videos: { put, sceneFiles: run, isOffered: () => Promise.resolve(isOffered), watch: (watcher: () => void) => {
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
  const input = {
    projectId: "11111111-1111-4111-8111-111111111111", runId: "22222222-2222-4222-8222-222222222222",
    from: ["C:\\mine\\scenes", "C:\\mine\\logo.svg"], to: "intro", keepHere: ["lib/**/*.js"], asVoice: ["speech.wav"], gone: ["old.html"],
  }
  const send = (args: object) => client.callTool({ name: VIDEO_ACTION.put, arguments: { ...input, ...args } })
  expect((await send({})).isError).toBeFalsy()
  expect(put).toHaveBeenCalledWith(input, expect.any(AbortSignal))
  for (const bad of [{ to: "../other" }, { gone: ["/root.js"] }, { asVoice: ["C:/sound.wav"] }, { runId: "old" }, { from: [] }]) {
    expect((await send(bad)).isError).toBe(true)
  }
  expect(put).toHaveBeenCalledOnce()
  const { projectId } = input
  for (const [name, args] of [[VIDEO_ACTION.get, { projectId, into: "/ours" }], [VIDEO_ACTION.person, { projectId, path: "/ours/photo.png" }]] as const) {
    expect((await client.callTool({ name, arguments: args })).isError).toBeFalsy()
    expect(run).toHaveBeenCalledWith(args, expect.any(AbortSignal))
  }
  run.mockClear()
  // An agent whose project the member left points things out to them, and leads them nowhere.
  const [click, mark] = await Promise.all([client.callTool({ name: "click", arguments: { name: "My video" } }), client.callTool({ name: "mark", arguments: { name: "My video", style: "outline" } })])
  expect([click.isError, click.content, mark.isError, run.mock.calls.length]).toEqual([true, [{ type: "text", text: "They left it." }], undefined, 1])
  await bridge.close()
})
