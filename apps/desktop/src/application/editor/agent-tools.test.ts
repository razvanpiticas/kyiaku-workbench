import { namesAFile, ONLY_THE_FOUNDER_ADDS, VIDEO_ACTION, videoInputSchema, type Result, type VideoExport } from "@workbench/contracts"
import { beforeEach, expect, test, vi } from "vitest"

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
const page = { open: vi.fn(() => Promise.resolve(opened)) }
const write = vi.fn(() => Promise.resolve({ key: "words", writtenMs: 12_000, lengthMs: 94_000, isWriting: true, parts: [] }))
const read = vi.fn(() => Promise.resolve(project))
const tell = vi.fn()

const video = (change: Partial<VideoExport> = {}): VideoExport => ({
  id: EXPORT, projectId: PROJECT, fileName: "Talk", folder: "Videos", size: "AsRecorded", status: "Running", percentDone: 10, secondsLeft: 40, tookSeconds: null,
  sizeBytes: null, missingBytes: null, failure: null, startedAtUtc: "2026-12-24T05:00:00.000Z", filmVersion: 3, whoAsked: "Agent", isReported: false, isSeen: false, ...change,
}) as VideoExport

beforeEach(() => {
  vi.clearAllMocks()
  hasPlan = true
  project = { name: "Talk", recordings: [{ id: RECORDING, fileName: "talk.mp4", fingerprint: FINGERPRINT }], used: [{ id: RECORDING, spokenTrack: 1, language: "en", hasSound: true }], isEmpty: false }
  here = { [FINGERPRINT]: { id: "file-1", isMissing: false } }
  opened = { ok: true, value: {} }
  exports = []
  tools = new VideoAgentTools({
    projects: { mayWrite: () => Promise.resolve(hasPlan), read },
    files: { here: () => Promise.resolve(here), open: (id: string) => Promise.resolve(id === "file-1" ? FILE : undefined) },
    transcriptions: { write }, exports: { list: () => exports },
    plans: "https://benevox.dev/dashboard/billing", tell, newId: () => EXPORT, failed: vi.fn(),
  } as unknown as ConstructorParameters<typeof VideoAgentTools>[0])
})

const reasonOf = (result: Result<unknown>) => result.ok ? "done" : result.error.reason
const both = async () => [await tools.transcribe({ projectId: PROJECT, recordingId: RECORDING }, page, signal), await tools.export({ projectId: PROJECT }, page, signal)].map(reasonOf)
const nothingHappened = () => {
  expect(write).not.toHaveBeenCalled()
  expect(tell).not.toHaveBeenCalled()
}

test("without a plan nothing begins, and the agent hears where the plans are", async () => {
  hasPlan = false
  exports = [video()]
  const reasons = [...await both(), reasonOf(await tools.follow(EXPORT, signal))]
  for (const reason of reasons) expect(reason).toMatch(/active plan or trial.*https:\/\/benevox\.dev\/dashboard\/billing/)
  expect(read).not.toHaveBeenCalled()
  expect(page.open).not.toHaveBeenCalled()
  nothingHappened()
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
})

test("a recording that the founder didn't add on this computer is refused, and one that went missing is named", async () => {
  here = {}
  expect(await both()).toEqual([ONLY_THE_FOUNDER_ADDS, ONLY_THE_FOUNDER_ADDS])
  here = { [FINGERPRINT]: { id: "file-1", isMissing: true } }
  for (const reason of await both()) expect(reason).toMatch(/^talk\.mp4 isn't where it was.*Find it/)
  nothingHappened()
})

test("nothing begins while the member sees another tab", async () => {
  opened = { ok: false, error: { code: "denied", reason: "The member sees another tab.", recovery: "review" } }
  expect(await both()).toEqual(["The member sees another tab.", "The member sees another tab."])
  nothingHappened()
})

test("the open page orders the agent's export once, and a page that came meanwhile hears of it too", async () => {
  const asked = tools.export({ projectId: PROJECT, fileName: "Talk" }, page, signal)
  await vi.waitFor(() => expect(tell).toHaveBeenCalledWith({ kind: "agentExport", projectId: PROJECT, fileName: "Talk", size: null, request: EXPORT }))
  tools.pageCame()
  expect(tell).toHaveBeenCalledTimes(2)
  expect(tools.whoAsked(EXPORT)).toBe("Agent")
  exports = [video()]
  tools.ordered(EXPORT, { ok: true, value: video() })
  expect(await asked).toMatchObject({ ok: true, value: { exportId: EXPORT, status: "Running", folder: "Videos" } })
  expect(tools.whoAsked(EXPORT)).toBe("Person")

  const followed = tools.follow(EXPORT, signal)
  await vi.waitFor(() => { exports = [video({ status: "Completed", percentDone: 100 })]; tools.exportsChanged() })
  expect(await followed).toMatchObject({ ok: true, value: { status: "Completed", percentDone: 100 } })
})
