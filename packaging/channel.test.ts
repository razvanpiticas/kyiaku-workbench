import { expect, test } from "vitest"

import { CHANNELS, readChannel, type Channel } from "./channel.ts"

const channels = Object.values(CHANNELS)

test("there are the test, dev and production channels", () => {
  expect(channels.map(channel => channel.name)).toEqual<Channel["name"][]>(["test", "dev", "production"])
})

test.each(["appId", "productName", "executable", "startupEntry", "scheme", "updates"] as const)("no two channels share their %s", field => {
  const values = channels.map(channel => channel[field])
  expect(new Set(values).size).toBe(values.length)
})

test("only the published channels are released", () => {
  expect(channels.filter(channel => channel.released).map(channel => channel.name)).toEqual<Channel["name"][]>(["dev", "production"])
})

test("an update address ends without a slash", () => {
  for (const { updates } of channels) expect(updates).toMatch(/^https:\/\/[^/]+(\/[^/]+)*$/)
})

test("WORKBENCH_CHANNEL names the channel, and the test channel is the default", () => {
  expect(readChannel(undefined)).toBe(CHANNELS.test)
  expect(readChannel("test")).toBe(CHANNELS.test)
  expect(readChannel("dev")).toBe(CHANNELS.dev)
  expect(readChannel("production")).toBe(CHANNELS.production)
  expect(() => readChannel("beta")).toThrow("Unknown WORKBENCH_CHANNEL beta")
})
