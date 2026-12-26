import { expect, test, vi } from "vitest"

import { partsMaker } from "./parts-maker.ts"

vi.mock("electron", () => ({ app: { getGPUInfo: () => Promise.reject(new Error("GPU access not allowed. Reason: GPU process crashed too many times")) } }))

test("a computer whose graphics chips nobody can name still has a maker, the same until Workbench ends, and other video tools are another", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
  const [maker, again, newer] = [await partsMaker("tools/1.0.0"), await partsMaker("tools/1.0.0"), await partsMaker("tools/1.1.0")]
  expect(JSON.parse(maker)).toMatchObject({ tools: "1.0.0", chips: [expect.stringMatching(/^unknown ./)] })
  expect(again).toBe(maker)
  expect(newer).not.toBe(maker)
  expect(logged).toHaveBeenCalledOnce()
})
