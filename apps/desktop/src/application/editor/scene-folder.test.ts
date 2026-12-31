import { MOST_CODE_BYTES } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import type { ReadSceneFile } from "./file-kinds.ts"
import type { SceneSources, SceneText } from "./scene-files.ts"
import { SceneFolder, type FolderService } from "./scene-folder.ts"

const PROJECT = "0199f0d0-0000-7000-8000-000000000022"
const RUN = "0199f0d0-0000-7000-8000-000000000033"
const FILE = "0199f0d0-0000-7000-8000-000000000044"
const TRANSCRIPT = "0199f0d0-0000-7000-8000-000000000055"
const input = { projectId: PROJECT, runId: RUN, from: "/ours" }
const signal = new AbortController().signal
const text = (value: string, bytes = value.length): SceneText => ({ text: value, sha256: value.padEnd(64, "0").slice(0, 64), bytes })
const local = (name: string, asVoice = false) => ({ local: "/ours/" + name, asVoice })
const song: ReadSceneFile = {
  kind: "Sound", name: "voice.ogg", path: "/ours/voice.ogg", changedAtMs: 1,
  facts: { fingerprint: "a".repeat(64), sizeBytes: 120, lengthMs: 1800, soundTracks: [{ index: 0, name: null }] },
}

function fixture(sources: SceneSources, known: readonly ReadSceneFile[] = []) {
  const has = new Set<string>()
  const studio = {
    missing: vi.fn<FolderService["missing"]>((_run, names) => Promise.resolve(names.filter(name => !has.has(name)))),
    send: vi.fn<FolderService["send"]>((_run, source) => {
      has.add(source.sha256)
      return Promise.resolve()
    }),
    put: vi.fn<FolderService["put"]>((_run, put) => Promise.resolve(put.flatMap(item => "file" in item ? [{ path: item.path, fileId: FILE }] : []))),
    voices: vi.fn<FolderService["voices"]>(() => Promise.resolve([{ fileId: FILE, transcriptId: TRANSCRIPT, heardLanguage: "en", isComplete: true, partCount: 2 }])),
  }
  const made = vi.fn(() => Promise.resolve())
  const keep = vi.fn((file: ReadSceneFile) => Promise.resolve({ file: { ...file, path: "/made/" + file.name }, isNew: true }))
  const remove = vi.fn(() => Promise.resolve())
  const isOpen = vi.fn(() => false)
  const folder = new SceneFolder({
    disk: { sources: () => Promise.resolve(sources), keep, remove },
    studio, failed: vi.fn(), isOpen,
    files: {
      inspect: async path => {
        const file = known.find(entry => entry.path === path)
        return file ? { ok: true, value: file } : { ok: false, problem: { code: "NotUsable", fileName: "bad" } }
      },
      made, copied: vi.fn(), deleted: vi.fn(),
    },
  })
  return { folder, studio, made, keep, remove, isOpen }
}

test("a folder is one step, code goes once even when shared between pages or sent again, and the member's paths stay here", async () => {
  const code = text("draw()")
  const { folder, studio, made } = fixture(new Map([
    ["a.html", text("<script src='shared.js'>")], ["shared.js", code], ["else.js", code],
  ]))
  const send = () => folder.put({ ...input, gone: ["old.html"] }, signal)
  expect((await send()).files).toContainEqual({ kind: "Code", path: "shared.js", sha256: code.sha256 })
  await send()
  expect(studio.send).toHaveBeenCalledTimes(2)
  expect(studio.put).toHaveBeenCalledTimes(2)
  expect(studio.put.mock.calls[0]?.[0]).toEqual({ projectId: PROJECT, runId: RUN, signal })
  expect(studio.put.mock.calls[0]?.[2]).toEqual(["old.html"])
  expect(JSON.stringify(studio.put.mock.calls)).not.toContain("/ours")
  expect(made).toHaveBeenCalledWith(PROJECT, [])
})

test("a page plus its imports, CSS and images has one 16 MB limit. Count a cycle only once and no other page", async () => {
  const files = new Map([
    ["scene/loop.html", text('<base href="../"><link href="theme.css"><script src="draw.js">', 500)],
    ["theme.css", text("url(images/bird.svg)", 100)], ["images/bird.svg", text("picture", 100)],
    ["draw.js", text("import 'circle.js'", 100)], ["circle.js", text("import 'draw.js'", MOST_CODE_BYTES - 800)],
    ["other.html", text("separate", MOST_CODE_BYTES)],
  ])
  const { folder, studio, keep } = fixture(files)
  files.set("images/bird.svg", text("picture", 101))
  await expect(folder.put(input, signal)).rejects.toThrow(/scene\/loop.html.*16 MB.*keepHere/)
  expect(studio.missing).not.toHaveBeenCalled()
  expect(keep).not.toHaveBeenCalled()
  files.set("images/bird.svg", text("picture", 100))
  expect((await folder.put(input, signal)).files).toHaveLength(files.size)
})

test("uploads in batches of at most four, and never an unknown text requested by the service", async () => {
  const files = new Map(Array.from({ length: 10 }, (_, i) => ["lib/" + i + ".js", text("source " + i)] as const))
  const { folder, studio } = fixture(files)
  let active = 0
  let most = 0
  studio.send.mockImplementation(async () => {
    most = Math.max(most, ++active)
    await Promise.resolve()
    active--
  })
  await folder.put(input, signal)
  expect(most).toBe(4)
  studio.missing.mockResolvedValueOnce(["unknown"])
  await expect(folder.put(input, signal)).rejects.toThrow(/outside/)
  expect(studio.put).toHaveBeenCalledOnce()
})

test("the project receives the picture's displayed width and height, and an unreadable size cannot block other files", async () => {
  const picture: ReadSceneFile = {
    kind: "Picture", name: "poster.webp", path: "/ours/poster.webp", changedAtMs: 1,
    facts: { fingerprint: "a".repeat(64), sizeBytes: 120, width: 1200, height: 800, isSeeThrough: true },
  }
  const broken: ReadSceneFile = { ...picture, name: "broken.jpg", path: "/ours/broken.jpg", facts: { fingerprint: "b".repeat(64), sizeBytes: 10 } }
  const { folder, studio } = fixture(new Map([picture, broken].map(file => [file.name, local(file.name)])), [picture, broken])
  const result = await folder.put(input, signal)
  expect(result.refused.map(item => item.path)).toEqual([broken.name])
  expect(studio.put.mock.calls[0]?.[1]).toMatchObject([{ path: picture.name, file: { kind: "Picture", width: 1200, height: 800 } }])
})

test("a voice stays on this computer, reaches Studio as sound and asks for words only when the page is open", async () => {
  const { folder, studio, isOpen, made } = fixture(new Map([[song.name, local(song.name, true)]]), [song])
  const first = await folder.put(input, signal)
  expect(first.files[0]).toMatchObject({ file: song.facts.fingerprint, lengthMs: 1800, asVoice: true, words: "Its words are written down once the project is open." })
  expect(studio.voices).not.toHaveBeenCalled()
  expect(studio.put.mock.calls[0]?.[1]).toEqual([{ path: song.name, isVoice: true, file: {
    kind: "Sound", fileName: song.name, fingerprint: song.facts.fingerprint, sizeBytes: 120, lengthMs: 1800,
    width: null, height: null, hasSound: true, isHdr: false, frameRate: null,
  } }])
  expect(made).toHaveBeenCalledWith(PROJECT, [{ ...song, path: "/made/voice.ogg" }])
  isOpen.mockReturnValue(true)
  expect((await folder.put(input, signal)).files[0]).toMatchObject({ words: { transcriptId: TRANSCRIPT, heardLanguage: "en", isComplete: true, partCount: 2 } })
})

test("a refusal names what the agent can do, including for a ProRes clip with a perfectly readable header", async () => {
  const clip: ReadSceneFile = {
    kind: "Recording", name: "wave.mov", path: "/ours/wave.mov", changedAtMs: 1,
    facts: { ...song.facts, width: 800, height: 600, rotation: 0, videoCodec: "prores", isCutOff: false, isHdr: false, frameRate: 30 },
  }
  const files = new Map(["wave.mov", "bad.png", "bad.ogg"].map(name => [name, local(name)]))
  const { folder, studio, keep } = fixture(files, [clip])
  const result = await folder.put(input, signal)
  expect(result.refused.map(item => item.why)).toEqual([expect.stringMatching(/wave.mov.*ProRes.*libvpx-vp9.*yuva420p/), expect.stringMatching(/PNG/), expect.stringMatching(/WAV/)])
  expect(keep).not.toHaveBeenCalled()
  expect(studio.put).not.toHaveBeenCalled()
})

test("only new private copies are removed when Studio does not support scenes yet", async () => {
  const { folder, studio, remove, made } = fixture(new Map([[song.name, local(song.name)]]), [song])
  studio.missing.mockRejectedValueOnce(new Error("Benevox doesn't know scenes yet."))
  await expect(folder.put(input, signal)).rejects.toThrow(/know scenes/)
  expect(remove).toHaveBeenCalledWith("/made/voice.ogg")
  expect(made).not.toHaveBeenCalled()
})
