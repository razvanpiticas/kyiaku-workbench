import { expect, test, vi } from "vitest"

import { PersonModels } from "../../packages/video-engine/src/person-models.ts"

const create = vi.hoisted(() => vi.fn())

vi.mock("node:module", () => ({
  createRequire: () => () => ({
    InferenceSession: { create },
    Tensor: class {
      dispose = vi.fn()
    },
  }),
}))

const pixel = { width: 1, height: 1, planes: new Float32Array([0.3, 0.6, 0.9]) }

test("the processor releases portrait memory between layers and keeps the reusable clip buffers", async () => {
  const matte = (alpha: number) => ({ data: new Float32Array([alpha]), dispose: vi.fn() })
  const run = vi.fn().mockResolvedValueOnce({ output_image: matte(0) }).mockResolvedValue({ alpha: matte(0.75) })
  const release = vi.fn()
  create.mockResolvedValue({ run, release })
  const photo = new PersonModels("tools", "photo.onnx", true)
  const clip = new PersonModels("tools", null, true)
  try {
    expect((await photo.matte(pixel)).alpha[0]).toBe(0.5)
    expect(create).toHaveBeenCalledWith("photo.onnx", expect.objectContaining({
      enableCpuMemArena: false,
      enableMemPattern: false,
      executionProviders: [{ name: "cpu", useArena: false }],
    }))
    expect((await clip.matte(pixel)).alpha[0]).toBe(0.75)
    await clip.matte(pixel)
    expect(create).toHaveBeenCalledWith(expect.stringMatching(/matte\.onnx$/), expect.objectContaining({
      enableCpuMemArena: true,
      enableMemPattern: true,
      executionProviders: ["cpu"],
    }))
    expect(create).toHaveBeenCalledTimes(2)
  } finally {
    await Promise.all([photo.close(), clip.close()])
  }
  expect(release).toHaveBeenCalledTimes(2)
})
