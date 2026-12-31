import { generateKeyPairSync } from "node:crypto"

import { signedFileSchema, type PersonToolsState } from "@workbench/contracts"
import { readPersonTools, signPersonTools } from "@workbench/packaging/person-tools"
import { expect, test, vi } from "vitest"

import { PersonTools } from "../../apps/desktop/src/application/editor/person-tools.ts"
import { UpdateFailure } from "../../apps/desktop/src/application/updates.ts"

const version = "1.0.0"

test("the person-tool list binds both roles, this channel and this computer", () => {
  const key = generateKeyPairSync("ed25519")
  const built = {
    version, os: signedFileSchema.shape.os.parse(process.platform), arch: signedFileSchema.shape.arch.parse(process.arch),
    url: "https://release.test/programs", digest: "a".repeat(64), size: 12, unpacked: 32,
  }
  const signed = signPersonTools({
    clips: { ...built, kind: "person-tools" },
    photographs: { ...built, kind: "person-photographs", url: "https://release.test/photograph" },
  }, key.privateKey)
  expect(readPersonTools(signed, key.publicKey)).toEqual(signed)
  expect(() => readPersonTools(signed, generateKeyPairSync("ed25519").publicKey)).toThrow(/signed/)
  for (const change of [{ digest: "b".repeat(64) }, { size: 10 }, { signature: signed.clips.signature }]) {
    expect(() => readPersonTools({ ...signed, photographs: { ...signed.photographs, ...change } }, key.publicKey)).toThrow(/signed/)
  }
  const other = signPersonTools({ ...signed, clips: { ...signed.clips, arch: built.arch === "x64" ? "arm64" : "x64" } }, key.privateKey)
  expect(() => readPersonTools(other, key.publicKey)).toThrow(/computer/)
})

function source(folder: string, size: number) {
  let installed = false
  const receiving = Promise.withResolvers<undefined>()
  const started = Promise.withResolvers<undefined>()
  return {
    offered: { version, size }, receiving, started,
    installed: () => Promise.resolve(installed ? { version, bytes: 2 * size } : undefined),
    installedFolder: () => Promise.resolve(installed ? folder : undefined),
    tidy: () => Promise.resolve(),
    remove: () => { installed = false; return Promise.resolve() },
    fetch: vi.fn(async (onBytes: (bytes: number) => void, signal: AbortSignal) => {
      signal.addEventListener("abort", () => receiving.reject(new Error("Stopped")), { once: true })
      onBytes(size / 2)
      started.resolve(undefined)
      await receiving.promise
      installed = true
    }),
  }
}

async function setup() {
  let used = false
  const clips = source("clips", 80)
  const photographs = source("photos", 490)
  const changed: PersonToolsState[] = []
  const finished = Promise.withResolvers<undefined>()
  const tools = await PersonTools.open({
    clips, photographs, photoFile: root => root + "/photo.onnx", failed: vi.fn(), isNeeded: () => used,
    changed: state => {
      changed.push(state)
      if (state.photographs === "Ready" || state.clips === "Failed") finished.resolve(undefined)
    },
  })
  return { tools, clips, photographs, changed, finished, use: (on: boolean) => { used = on } }
}

test("a single press for photographs fetches the runtime first and announces both completions", async () => {
  const { tools, clips, photographs, changed, finished, use } = await setup()
  expect(await tools.files(false)).toBeUndefined()
  expect(clips.fetch).not.toHaveBeenCalled()
  expect(tools.install(true)).toMatchObject({ clips: "Installing", photographs: "Installing", clipBytes: 80, photographBytes: 490 })
  expect(photographs.fetch).not.toHaveBeenCalled()
  tools.install(true)
  clips.receiving.resolve(undefined)
  await photographs.started.promise
  expect(clips.fetch).toHaveBeenCalledOnce()
  expect(await tools.files(false)).toEqual({ folder: "clips", photograph: null })
  expect(await tools.files(true)).toBeUndefined()
  expect(changed).toContainEqual(expect.objectContaining({ clips: "Ready", photographs: "Installing", share: 80 / 570 }))
  photographs.receiving.resolve(undefined)
  await finished.promise
  expect(changed.at(-1)).toMatchObject({ clips: "Ready", photographs: "Ready", share: 1 })
  expect(changed.map(({ share }) => share)).toEqual(changed.map(({ share }) => share).sort((a, b) => a - b))
  expect(tools.installedBytes).toBe(1140)
  expect(await tools.files(true)).toEqual({ folder: "clips", photograph: "photos/photo.onnx" })
  use(true)
  expect(await tools.remove()).toMatchObject({ ok: false })
  use(false)
  expect(await tools.remove()).toEqual({ ok: true, value: null })
  expect(await tools.files(false)).toBeUndefined()
})

test("without room the photograph never starts, and the page sees the missing bytes", async () => {
  const { tools, clips, photographs, finished } = await setup()
  tools.install(true)
  clips.receiving.reject(new UpdateFailure("space", "There is no room", { missingBytes: 35 }))
  await finished.promise
  expect(tools.state).toMatchObject({ clips: "Failed", photographs: "Missing", neededBytes: 35 })
  expect(photographs.fetch).not.toHaveBeenCalled()
})

test("stop during the first download leaves neither model", async () => {
  const { tools, photographs } = await setup()
  tools.install(true)
  await tools.stop()
  expect(tools.state).toMatchObject({ clips: "Missing", photographs: "Missing" })
  expect(photographs.fetch).not.toHaveBeenCalled()
})
