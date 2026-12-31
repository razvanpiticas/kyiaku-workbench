import { namesAFile, ONLY_THE_FOUNDER_ADDS, VIDEO_ACTION, videoInputSchema, type Result, type VideoExport } from "@workbench/contracts"
import { beforeEach, expect, test, vi } from "vitest"

import { AgentLooks } from "./agent-looks.ts"
import { VideoAgentTools, type MemberProject } from "./agent-tools.ts"
import type { RecordingFile } from "./file-kinds.ts"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const RECORDING = "22222222-2222-4222-8222-222222222222"
const EXPORT = "33333333-3333-4333-8333-333333333333"
const FINGERPRINT = "a".repeat(64)
const signal = new AbortController().signal
const FILE = { id: "file-1" } as RecordingFile

let hasPlan: boolean
let project: MemberProject | undefined
let here: Record<string, { readonly id: string, readonly isMissing: boolean }>
let opened: Result<unknown>
let exports: VideoExport[]
let tools: VideoAgentTools
let looks: AgentLooks
const usedFor = vi.fn(() => Promise.resolve([
  { use: "Music", file: { kind: "Sound", id: "file-2", fingerprint: "b".repeat(64), fileName: "quiet-morning.mp3", sizeBytes: 3_000_000, lengthMs: 182_000, soundTracks: [{ index: 0, name: null }] } },
  { use: "PictureOrClip", file: { kind: "Video", id: "file-3", fingerprint: "c".repeat(64), fileName: "phone.mp4", lengthMs: 3_000 } },
  { use: "PictureOrClip", file: { kind: "Picture", id: "file-4", fingerprint: "d".repeat(64), fileName: "logo.png", sizeBytes: 20_000 } },
]))
/** Whether the product's view shows the project, and whoever hears that it moved. */
let isOpen: boolean
let moved: Set<() => void>
let isInFront: boolean
/** What became of the agent's tab: whether it may open the project, and how long it may still wait for it. */
let mayOpen: boolean
let leftMs: number
let words: { readonly writtenMs: number, readonly isWriting: boolean }
const rested = vi.fn()
const page = {
  tab: "one",
  isInFront: () => isInFront,
  open: vi.fn(() => {
    if (opened.ok) shows(true)
    return Promise.resolve(opened)
  }),
}
/** The product's view shows the project, or another page. */
function shows(project: boolean): void {
  isOpen = project
  for (const watcher of [...moved]) watcher()
}
const waitsForPage = vi.fn(() => leftMs)
const videoRefusalFor = vi.fn((): string | undefined => undefined)
const soFar = () => Promise.resolve({ key: "words", lengthMs: 94_000, ...words })
const write = vi.fn(soFar)
const read = vi.fn(() => Promise.resolve(project))
const put = vi.fn(() => Promise.resolve({ files: [], refused: [], gone: ["old.html"] }))
const change = { projectId: PROJECT, runId: EXPORT, gone: ["old.html"] }
const tell = vi.fn()
const get = vi.fn(() => Promise.resolve({ files: ["clock.html"], missing: [], refused: [] }))
const agent = vi.fn(() => Promise.resolve({ status: "NeedsDownload" }))
const voice = { id: "voice", kind: "Sound", facts: { fingerprint: "e".repeat(64), soundTracks: [{ index: 0 }] } }
const take = vi.fn((_wanted: object) => Promise.resolve({ ok: true, value: { title: "Shop", url: "https://shop.example/", widthPx: 1440, heightPx: 900, nextPx: null, jpegs: [Uint8Array.of(1)] } }))

const video = (change: Partial<VideoExport> = {}): VideoExport => ({
  id: EXPORT, projectId: PROJECT, fileName: "Talk", folder: "Videos", size: "AsRecorded", status: "Running", percentDone: 10, secondsLeft: 40, tookSeconds: null,
  sizeBytes: null, missingBytes: null, failure: null, startedAtUtc: "2026-12-24T05:00:00.000Z", filmVersion: 3, whoAsked: "Agent", isReported: false, isSeen: false, ...change,
}) as VideoExport

beforeEach(() => {
  vi.clearAllMocks()
  hasPlan = true
  project = { name: "Talk", recordings: [{ id: RECORDING, fileName: "talk.mp4", fingerprint: FINGERPRINT, isOfLook: false }], used: [{ id: RECORDING, spokenTrack: 1, language: "en", hasSound: true }], isEmpty: false }
  here = { [FINGERPRINT]: { id: "file-1", isMissing: false } }
  opened = { ok: true, value: {} }
  exports = []
  isOpen = false
  isInFront = true
  mayOpen = true
  leftMs = 20 * 60_000
  words = { writtenMs: 12_000, isWriting: false }
  moved = new Set()
  looks = new AgentLooks({ tell, newId: () => EXPORT, changed: () => undefined })
  tools = new VideoAgentTools({
    projects: { mayWrite: () => Promise.resolve(hasPlan), read },
    sight: { inspect: vi.fn() }, take: { get }, people: { agent },
    looks, photos: { take }, files: { usedFor, open: (id: string) => Promise.resolve(id === "voice" ? voice : undefined), here: () => Promise.resolve(here), openRecording: (id: string) => Promise.resolve(id === "file-1" ? FILE : undefined) },
    transcriptions: { write, soFar }, rows: { read: vi.fn() }, exports: { find: (id: string) => exports.find(one => one.id === id), stop: vi.fn(), goOn: vi.fn() },
    pages: {
      isOpen: () => isOpen,
      wasLeftSince: () => false,
      leadsTo: () => "Elsewhere",
      watch: (watcher: () => void) => {
        moved.add(watcher)
        return () => moved.delete(watcher)
      },
      opened: async (_projectId: string, waits: AbortSignal) => {
        while (!isOpen && !waits.aborted) await new Promise<void>(resolve => {
          moved.add(resolve)
          waits.addEventListener("abort", () => resolve())
        })
        return isOpen
      },
    },
    work: { mayOpen: () => mayOpen, waitsForPage, videoRefusalFor, workOf: () => ({ projectId: PROJECT, runId: EXPORT }) }, folder: { put }, keepAwake: () => rested,
    plans: "https://benevox.dev/dashboard/billing", tell, newId: () => EXPORT, failed: vi.fn(),
  } as unknown as ConstructorParameters<typeof VideoAgentTools>[0])
})

const reasonOf = (result: Result<unknown>) => result.ok ? "done" : result.error.reason
const both = async () => [await tools.transcribe({ projectId: PROJECT, recordingId: RECORDING }, page, signal), await tools.export({ projectId: PROJECT }, page, signal)].map(reasonOf)
const look = (momentsMs: number[]) => tools.lookAt({ projectId: PROJECT, momentsMs }, page, signal)
const nothingHappened = () => {
  expect(write).not.toHaveBeenCalled()
  expect(tell).not.toHaveBeenCalled()
}

test("without a plan nothing begins, and the agent hears where the plans are", async () => {
  hasPlan = false
  exports = [video()]
  expect(reasonOf(await tools.put(change, page, signal))).toMatch(/active plan or trial/)
  expect(put).not.toHaveBeenCalled()
  const reasons = [...await both(), reasonOf(await tools.follow({ exportId: EXPORT }, signal)), reasonOf(await look([0])), reasonOf(await tools.listFiles({ projectId: PROJECT }, signal))]
  for (const reason of reasons) expect(reason).toMatch(/active plan or trial.*https:\/\/benevox\.dev\/dashboard\/billing/)
  expect(read).not.toHaveBeenCalled()
  expect(page.open).not.toHaveBeenCalled()
  nothingHappened()
})

test("only the tab's own run can change the folder, even when the project is closed and has no recording", async () => {
  for (const mismatch of [{ projectId: RECORDING }, { runId: RECORDING }]) {
    expect(reasonOf(await tools.put({ ...change, ...mismatch }, page, signal))).toMatch(/start_run/)
  }
  videoRefusalFor.mockReturnValueOnce("The founder stopped this work.")
  expect(reasonOf(await tools.put(change, page, signal))).toMatch(/stopped/)
  expect(put).not.toHaveBeenCalled()
  expect(reasonOf(await tools.put(change, page, signal))).toBe("done")
  expect(put).toHaveBeenCalledWith(change, signal)
  expect(page.open).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
})

test("a path gets nowhere, in whatever place it stands", () => {
  const byPath = { projectId: PROJECT, recordingId: "C:\\Users\\me\\secret.mp4" }
  expect(videoInputSchema[VIDEO_ACTION.transcribe].safeParse(byPath).success).toBe(false)
  expect(namesAFile(VIDEO_ACTION.transcribe, byPath)).toBe(true)
  const intoFolder = { projectId: PROJECT, folder: "Desktop" }
  expect(videoInputSchema[VIDEO_ACTION.export].safeParse(intoFolder).success).toBe(false)
  expect(namesAFile(VIDEO_ACTION.export, intoFolder)).toBe(true)
  expect(videoInputSchema[VIDEO_ACTION.export].safeParse({ projectId: PROJECT, fileName: "../elsewhere" }).success).toBe(false)
  expect(namesAFile(VIDEO_ACTION.export, { projectId: PROJECT, fileName: "Talk" })).toBe(false)
  expect(namesAFile(VIDEO_ACTION.files, { projectId: PROJECT, folder: "Desktop" })).toBe(true)
  const misspelt = { projectId: PROJECT, moments: [0] }
  expect(namesAFile(VIDEO_ACTION.look, misspelt)).toBe(false)
  expect(videoInputSchema[VIDEO_ACTION.look].safeParse(misspelt).error?.issues).toContainEqual(expect.objectContaining({ code: "unrecognized_keys", keys: ["moments"] }))
})

test("a recording that the founder didn't add on this computer is refused, and one that went missing is named", async () => {
  here = {}
  expect(await both()).toEqual([ONLY_THE_FOUNDER_ADDS, ONLY_THE_FOUNDER_ADDS])
  here = { [FINGERPRINT]: { id: "file-1", isMissing: true } }
  for (const reason of await both()) expect(reason).toMatch(/^talk\.mp4 isn't where it was.*Find it/)
  nothingHappened()
})

test("nothing begins in a project that can't be opened, or for an agent that may do nothing now", async () => {
  opened = { ok: false, error: { code: "offline", reason: "The page didn't come.", recovery: "retry" } }
  expect(await both()).toEqual(["The page didn't come.", "The page didn't come."])
  videoRefusalFor.mockReturnValue("The founder stopped this work.")
  expect(await both()).toEqual(["The founder stopped this work.", "The founder stopped this work."])
  videoRefusalFor.mockReset()
  nothingHappened()
})

test("an agent looks in the open project behind another tab, and the page rests again after it", async () => {
  isOpen = true
  isInFront = false
  const seen = look([0])
  await vi.waitFor(() => expect(tell).toHaveBeenCalledOnce())
  expect(rested).not.toHaveBeenCalled()
  looks.take(EXPORT, 0, Uint8Array.of(1))
  looks.done({ request: EXPORT, moments: [{ atMs: 0, isAfterTheEnd: false }] })
  expect((await seen).ok).toBe(true)
  expect(rested).toHaveBeenCalledOnce()
  expect(page.open).not.toHaveBeenCalled()
})

test("a project that the founder closed is waited for, 90 seconds a call and 20 minutes in all, and the look goes on once it is open", async () => {
  vi.useFakeTimers()
  try {
    mayOpen = false
    const closed = look([0])
    await vi.advanceTimersByTimeAsync(89_999)
    let answer: Awaited<typeof closed> | undefined
    void closed.then(given => { answer = given })
    await vi.advanceTimersByTimeAsync(0)
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(answer).toEqual({ ok: true, value: { status: "ProjectClosed", next: expect.stringMatching(/^Call this again,/) as string } })

    const seen = look([0])
    await vi.advanceTimersByTimeAsync(30_000)
    shows(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(tell).toHaveBeenCalledOnce()
    looks.take(EXPORT, 0, Uint8Array.of(1))
    looks.done({ request: EXPORT, moments: [{ atMs: 0, isAfterTheEnd: false }] })
    expect((await seen).ok).toBe(true)

    // The rest of the 20 minutes is shorter than a call.
    shows(false)
    leftMs = 10_000
    const last = look([0])
    await vi.advanceTimersByTimeAsync(9999)
    leftMs = 0
    await vi.advanceTimersByTimeAsync(1)
    expect(reasonOf(await last)).toMatch(/^The project was closed for 20 minutes, so this work was ended\./)
    expect(page.open).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

test("an intro of the look keeps no words back, and an export only until its file is here", async () => {
  const INTRO = { id: "44444444-4444-4444-8444-444444444444", fileName: "hello.mp4", fingerprint: "e".repeat(64), isOfLook: true }
  project = { name: "Talk", isEmpty: false, recordings: [INTRO, ...project?.recordings ?? []], used: [{ id: INTRO.id, spokenTrack: 0, language: "auto", hasSound: true }, ...project?.used ?? []] }
  expect(reasonOf(await tools.transcribe({ projectId: PROJECT, recordingId: INTRO.id }, page, signal))).toBe("This is the intro or outro of the look. Nobody needs its words.")
  const [words, video] = await both()
  expect(words).toBe("done")
  expect(video).toBe("“hello.mp4” is still on its way to this computer. Ask again in a minute.")
  expect(tell).not.toHaveBeenCalled()

  here = { ...here, [INTRO.fingerprint]: { id: "file-9", isMissing: false } }
  const stop = new AbortController()
  const asked = tools.export({ projectId: PROJECT }, page, stop.signal)
  await vi.waitFor(() => expect(tell).toHaveBeenCalledWith(expect.objectContaining({ kind: "agentExport" })))
  stop.abort()
  await asked
})

test("the words are waited for to their end, up to 90 seconds, and with the project closed too", async () => {
  vi.useFakeTimers()
  try {
    words = { writtenMs: 12_000, isWriting: true }
    const transcribe = () => tools.transcribe({ projectId: PROJECT, recordingId: RECORDING }, page, signal)
    const slow = transcribe()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(await slow).toEqual({ ok: true, value: { writtenMs: 12_000, lengthMs: 94_000, isWriting: true } })

    const whole = transcribe()
    await vi.advanceTimersByTimeAsync(1000)
    mayOpen = false
    shows(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(waitsForPage).toHaveBeenCalledWith("one", { projectId: PROJECT })
    words = { writtenMs: 94_000, isWriting: true }
    tools.wordsChanged()
    await vi.advanceTimersByTimeAsync(1000)
    shows(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(await whole).toEqual({ ok: true, value: { writtenMs: 94_000, lengthMs: 94_000, isWriting: true } })
  } finally {
    vi.useRealTimers()
  }
})

test("the open page orders the agent's export once, and a page that came meanwhile hears of it too", async () => {
  const asked = tools.export({ projectId: PROJECT, fileName: "Talk" }, page, signal)
  await vi.waitFor(() => expect(tell).toHaveBeenCalledWith({ kind: "agentExport", projectId: PROJECT, fileName: "Talk", size: null, request: EXPORT }))
  tools.pageCame()
  expect(tell).toHaveBeenCalledTimes(2)
  expect(tools.whoAsked(EXPORT)).toBe("Agent")
  exports = [video()]
  tools.ordered(EXPORT, { ok: true, value: video() })
  expect(await asked).toMatchObject({ ok: true, value: { exportId: EXPORT, status: "Running", folder: "Videos", tookSeconds: null, secondsMadeAgain: null } })
  expect(tools.whoAsked(EXPORT)).toBe("Person")

  const followed = tools.follow({ exportId: EXPORT }, signal)
  await vi.waitFor(() => { exports = [video({ status: "Completed", percentDone: 100, tookSeconds: 9, madeSeconds: 172 / 30 })]; tools.exportsChanged() })
  expect(await followed).toMatchObject({ ok: true, value: { status: "Completed", percentDone: 100, tookSeconds: 9, secondsMadeAgain: 5.7 } })
})

test("the open page draws what an agent looks at, up to 10 moments, and says which file is missing", async () => {
  const eleven = videoInputSchema[VIDEO_ACTION.look].safeParse({ projectId: PROJECT, momentsMs: Array.from({ length: 11 }, (_, second) => second * 1000) })
  expect(eleven.error?.issues.map(({ message }) => message)).toEqual(["At most 10 moments at once."])

  const seen = look([12_000, 99_000])
  await vi.waitFor(() => expect(tell).toHaveBeenCalledWith({ kind: "agentLook", projectId: PROJECT, momentsMs: [12_000, 99_000], request: EXPORT }))
  const [first, last] = [Uint8Array.of(1), Uint8Array.of(2)]
  expect([looks.take(EXPORT, 1, last), looks.take(EXPORT, 0, first), looks.take(EXPORT, 2, last), looks.take(PROJECT, 0, first)]).toEqual([true, true, false, false])
  looks.done({ request: EXPORT, moments: [{ atMs: 12_000, isAfterTheEnd: false }, { atMs: 93_967, isAfterTheEnd: true }] })
  expect(await seen).toEqual({ ok: true, value: [{ atMs: 12_000, isAfterTheEnd: false, jpeg: first }, { atMs: 93_967, isAfterTheEnd: true, jpeg: last }] })

  const missing = look([0])
  await vi.waitFor(() => expect(looks.failed({ request: EXPORT, why: "FileMissing", fileName: "camera.mp4" })).toBe(true))
  expect(reasonOf(await missing)).toMatch(/^camera\.mp4 isn't where it was.*Find it/)
  expect(looks.failed({ request: EXPORT, why: "CantDraw", fileName: null })).toBe(false)
})

test("an agent looks at a look or a piece of it without a project, on any page of Benevox, and hears when it is gone or on its way", async () => {
  const [LOOK, PIECE] = [RECORDING, FINGERPRINT.slice(0, 8) + "-4444-4444-8444-444444444444"]
  const parse = (input: object) => videoInputSchema[VIDEO_ACTION.look].safeParse({ momentsMs: [0], ...input }).error?.issues.map(({ message }) => message)
  const oneOfTwo = "Name a project or a look, one of the two."
  expect([parse({}), parse({ projectId: PROJECT, lookId: LOOK }), parse({ lookId: LOOK, pieceId: PIECE, isLarge: true }), parse({ projectId: PROJECT, pieceId: PIECE })])
    .toEqual([[oneOfTwo], [oneOfTwo], undefined, ["pieceId and isLarge belong to a look."]])

  const at = () => tools.lookAt({ lookId: LOOK, pieceId: PIECE, momentsMs: [0, 900] }, page, signal)
  const drawn = at()
  await vi.waitFor(() => expect(tell).toHaveBeenCalledWith({ kind: "agentPieceLook", lookId: LOOK, pieceId: PIECE, momentsMs: [0, 900], isLarge: false, request: EXPORT }))
  expect(page.open).toHaveBeenCalledWith({ page: "Any" }, signal)
  for (const place of [0, 1]) looks.take(EXPORT, place, Uint8Array.of(place))
  looks.done({ request: EXPORT, moments: [{ atMs: 0, isAfterTheEnd: false }, { atMs: 900, isAfterTheEnd: false }] })
  expect((await drawn).ok).toBe(true)
  // No project is read for it, so nothing of a project can refuse it.
  expect(read).not.toHaveBeenCalled()

  for (const [failure, sentence] of [[{ why: "Gone", fileName: null }, /isn't there any more/], [{ why: "OnItsWay", fileName: "loop.mp4" }, /^“loop\.mp4” is still on its way/], [{ why: "NothingToSee", fileName: "Soft bell" }, /^“Soft bell” is a sound, .* Go on\.$/]] as const) {
    const refused = at()
    await vi.waitFor(() => expect(looks.failed({ request: EXPORT, ...failure })).toBe(true))
    expect(reasonOf(await refused)).toMatch(sentence)
  }

  shows(false)
  mayOpen = false
  const waiting = tools.lookAt({ lookId: LOOK, momentsMs: [0] }, page, signal)
  await vi.waitFor(() => expect(waitsForPage).toHaveBeenCalled())
  shows(true)
  await vi.waitFor(() => expect(looks.failed({ request: EXPORT, why: "Gone", fileName: null })).toBe(true))
  await waiting
  hasPlan = false
  expect(reasonOf(await at())).toMatch(/active plan or trial/)
})

test("a public page is photographed for an agent whose shell can't, and no other address is even asked for", async () => {
  const named = (url: string) => videoInputSchema[VIDEO_ACTION.photograph].safeParse({ url }).success
  expect(["https://shop.example/prices", "http://shop.example", "file:///C:/Users", "shop.example"].map(named)).toEqual([true, false, false, false])

  expect((await tools.photograph({ url: "https://shop.example" }, page, signal)).ok).toBe(true)
  expect(take).toHaveBeenCalledWith({ url: "https://shop.example", isDark: false, fromPx: 0 }, signal)
  hasPlan = false
  expect(reasonOf(await tools.photograph({ url: "https://shop.example" }, page, signal))).toMatch(/active plan or trial/)
  hasPlan = true
  videoRefusalFor.mockReturnValueOnce("The founder stopped this work.")
  expect(reasonOf(await tools.photograph({ url: "https://shop.example" }, page, signal))).toBe("The founder stopped this work.")
  expect(take).toHaveBeenCalledTimes(1)
})

test("the page does the next thing only when it is done with the one before", async () => {
  const [first, second] = [look([0]), look([1000])]
  await vi.waitFor(() => expect(tell).toHaveBeenCalledTimes(1))
  expect(page.open).toHaveBeenCalledTimes(1)
  looks.failed({ request: EXPORT, why: "CantDraw", fileName: null })
  expect((await first).ok).toBe(false)
  await vi.waitFor(() => expect(tell).toHaveBeenCalledTimes(2))
  looks.take(EXPORT, 0, Uint8Array.of(1))
  looks.done({ request: EXPORT, moments: [{ atMs: 1000, isAfterTheEnd: false }] })
  expect((await second).ok).toBe(true)
})

test("an agent hears of the files that the founder used by their names, and never where they are", async () => {
  expect(await tools.listFiles({ projectId: PROJECT }, signal)).toEqual({ ok: true, value: { files: [
    { file: "b".repeat(64), name: "quiet-morning.mp3", kind: "Music", lengthMs: 182_000 },
    { file: "c".repeat(64), name: "phone.mp4", kind: "Clip", lengthMs: 3_000 },
    { file: "d".repeat(64), name: "logo.png", kind: "Picture", lengthMs: null },
  ] } })
})

test("a project sound is written under its fingerprint and asks the page for the file transcript", async () => {
  if (!project) throw new Error("Missing test project")
  const file = voice.facts.fingerprint
  project = { ...project, files: [{ id: EXPORT, fileName: "voice.ogg", fingerprint: file, kind: "Sound", lengthMs: 2000 }], folder: { "voice.ogg": { fileId: EXPORT, isVoice: true } } }
  here[file] = { id: voice.id, isMissing: false }
  expect(await tools.listFiles({ projectId: PROJECT }, signal)).toMatchObject({ ok: true, value: { files: expect.arrayContaining([{ file, fileId: EXPORT, name: "voice.ogg", kind: "Voice", lengthMs: 2000 }]) as unknown } })
  expect(await tools.transcribe({ projectId: PROJECT, file }, page, signal)).toMatchObject({ ok: true, value: { writtenMs: 12000 } })
  expect(tell).toHaveBeenCalledWith({ kind: "agentWords", projectId: PROJECT, fileId: EXPORT })
  expect(write).toHaveBeenCalledWith(voice, 0, "auto")
  expect(await tools.transcribe({ projectId: PROJECT, file: "gone" }, page, signal)).toMatchObject({ ok: false })
  expect(write).toHaveBeenCalledOnce()
})

test("folder reads and person cuts require a project and plan but do not open the project", async () => {
  expect(await tools.sceneFiles({ projectId: PROJECT, into: "/mine" }, page, signal)).toMatchObject({ ok: true, value: { files: ["clock.html"] } })
  const input = { projectId: PROJECT, path: "/mine/model.png" }
  expect(await tools.sceneFiles(input, page, signal)).toMatchObject({ ok: true, value: { status: "NeedsDownload" } })
  expect(agent).toHaveBeenCalledWith(input, project, EXPORT, signal)
  expect(await tools.sceneFiles({ ...input, projectId: EXPORT }, page, signal)).toMatchObject({ ok: false })
  hasPlan = false
  expect(await tools.sceneFiles({ projectId: PROJECT, into: "/mine" }, page, signal)).toMatchObject({ ok: false })
  expect(agent).toHaveBeenCalledOnce()
  expect(get).toHaveBeenCalledOnce()
  expect(page.open).not.toHaveBeenCalled()
})
