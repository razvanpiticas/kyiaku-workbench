import { AGENT, DEFAULT_PROFILE_ID } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { Connections, type Connection } from "./connections.ts"

const pair = (agent: Connection["profile"]["agent"], product: Connection["product"]): Connection => ({ profile: { agent, profileId: DEFAULT_PROFILE_ID }, product })
const [claude, codex] = [pair(AGENT.claudeCode, "fuseki"), pair(AGENT.codex, "fuseki")]

test("names each agent that was never given access, and follows every change", async () => {
  const given = new Set([codex])
  const publish = vi.fn()
  const connections = new Connections({ pairs: [claude, codex], isGiven: one => Promise.resolve(given.has(one)), publish, failed: vi.fn() })
  expect(connections.state).toEqual({ type: "connections", missing: [] })
  await connections.refresh()
  expect(publish).toHaveBeenLastCalledWith({ type: "connections", missing: [claude] })
  given.add(claude)
  await connections.refresh()
  expect(connections.state.missing).toEqual([])
})

test("an access that nobody could look up isn't called missing", async () => {
  const failed = vi.fn()
  const connections = new Connections({
    pairs: [claude, codex], isGiven: one => one === claude ? Promise.reject(new Error("locked folder")) : Promise.resolve(false), publish: vi.fn(), failed,
  })
  await connections.refresh()
  expect(connections.state.missing).toEqual([codex])
  expect(failed).toHaveBeenCalledOnce()
})

test("a slow answer never replaces a newer one", async () => {
  const first = Promise.withResolvers<boolean>()
  const answers = [first.promise, Promise.resolve(true)]
  const connections = new Connections({ pairs: [claude], isGiven: () => answers.shift() ?? Promise.resolve(true), publish: vi.fn(), failed: vi.fn() })
  const both = [connections.refresh(), connections.refresh()]
  first.resolve(false)
  await Promise.all(both)
  expect(connections.state.missing).toEqual([])
})
