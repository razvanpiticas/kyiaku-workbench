import { expect, test, vi } from "vitest"

import type { SoundFile } from "./file-kinds.ts"
import { MadeSounds } from "./made-sounds.ts"
import type { VideoEngine } from "./video-engine.ts"

const file: SoundFile = {
  kind: "Sound", id: "voice", name: "voice.wav", path: "/voice.wav", changedAtMs: 1,
  facts: { fingerprint: "a".repeat(64), sizeBytes: 120, lengthMs: 1_800, soundTracks: [{ index: 0, name: null }] },
}
const order = { id: file.id, track: 0, as: { speed: [{ atMs: 0, percent: 80, bend: 0 }], lengthMs: 2_250, semitones: 2 } }

function setup() {
  const started = Promise.withResolvers<undefined>()
  const finish = Promise.withResolvers<undefined>()
  const engine = {
    makeSound: vi.fn<VideoEngine["makeSound"]>(async (_job, share) => {
      share(0.5)
      started.resolve(undefined)
      await finish.promise
    }),
    bands: vi.fn<VideoEngine["bands"]>(() => Promise.resolve()),
    beats: vi.fn<VideoEngine["beats"]>(() => Promise.resolve()),
  }
  const sounds = new MadeSounds({
    files: { open: id => Promise.resolve(id === file.id ? file : undefined) },
    store: { soundFile: (key, kind) => Promise.resolve({ path: key + "/" + kind, exists: false }) },
    voices: { whenDone: vi.fn(), nameOf: vi.fn() }, failed: vi.fn(), engine,
  })
  return { sounds, engine, started: started.promise, finish: () => finish.resolve(undefined) }
}

test("a preview and the export share one changed sound, which only its file can use", async () => {
  const { sounds, engine, started, finish } = setup()
  const first = await sounds.make(order)
  if (!first.ok) throw new Error("Missing file")
  const { key } = first.value
  await started
  expect(await sounds.make(order)).toEqual({ ok: true, value: { key, share: 0.5 } })
  expect(sounds.read("made", key, 0)).toBeUndefined()
  const signal = new AbortController().signal
  await expect(sounds.whenDone(key, file, 1, signal)).rejects.toThrow("isn't here")
  const result = sounds.whenDone(key, file, 0, signal)
  finish()
  expect(await result).toBe(key + "/made")
  expect(await sounds.make(order)).toEqual({ ok: true, value: { key, share: 1 } })
  expect(sounds.read("made", key, 0)).toBe(key + "/made")
  expect(engine.makeSound).toHaveBeenCalledOnce()
  expect(await sounds.measure({ id: file.id, what: "Bands", made: key })).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(sounds.read("bands", key, 0)).toBe(key + "/bands"))
  expect(engine.bands.mock.calls[0]?.[0]).toMatchObject({ path: key + "/made", lengthMs: 2_250, track: 0 })
  expect(await sounds.make({ ...order, track: 1 })).toMatchObject({ ok: false })
  expect(await sounds.make({ ...order, cleaned: "Light" })).toMatchObject({ ok: false })
  await sounds.stopAll()
  expect(sounds.read("made", key, 0)).toBeUndefined()
})

test("asking for bands and beats together measures a file once", async () => {
  const { sounds, engine } = setup()
  await Promise.all([sounds.measure({ id: file.id, what: "Bands" }), sounds.measure({ id: file.id, what: "Beats" })])
  await vi.waitFor(() => expect(sounds.read("beats", file.id, 0)).toMatch(/\/beats$/))
  expect(engine.bands).toHaveBeenCalledOnce()
  expect(engine.beats).toHaveBeenCalledOnce()
  expect(engine.beats.mock.calls[0]?.[0].bands).toBe(sounds.read("bands", file.id, 0))
  expect(await sounds.measure({ id: file.id, what: "Beats" })).toEqual({ ok: true, value: { share: 1 } })
})
