import { linkEventSchema, type PersonProgress, type PersonToolsState } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import type { ProjectAssets } from "../../apps/desktop/src/application/editor/agent-files.ts"
import type { LocalFile } from "../../apps/desktop/src/application/editor/file-kinds.ts"
import { PersonCutting } from "../../apps/desktop/src/application/editor/person-cutting.ts"

const projectId = "0199f0d0-0000-7000-8000-000000000022"
const id = "0199f0d0-0000-7000-8000-000000000033"
const fileId = "0199f0d0-0000-7000-8000-000000000044"
const madeId = "0199f0d0-0000-7000-8000-000000000055"
const savedId = "0199f0d0-0000-7000-8000-000000000066"
const original = "a".repeat(64)
const made = "b".repeat(64)
const source: LocalFile = { id: fileId, kind: "Picture", name: "anna.jpg", path: "/home/private/anna.jpg", facts: { fingerprint: original, sizeBytes: 2_000 }, changedAtMs: 1 }
const result: LocalFile = { id: madeId, kind: "Picture", name: "anna, cut out.png", path: "/video/made/1234", facts: { fingerprint: made, sizeBytes: 500 }, changedAtMs: 2 }
const project: ProjectAssets = { files: [{ id: fileId, kind: "Picture", fileName: source.name, fingerprint: original, lengthMs: null }] }
const agent = { projectId, file: original, to: "people" }
const signal = new AbortController().signal
const ready: PersonToolsState = { clips: "Ready", photographs: "Ready", share: 1, neededBytes: null, clipBytes: 80, photographBytes: 490 }
const missing: PersonToolsState = { ...ready, clips: "Missing", photographs: "Missing", share: 0 }
const installing: PersonToolsState = { ...ready, clips: "Installing", photographs: "Installing", share: 0.1 }

function fixture(state = ready) {
  const put = vi.fn(() => Promise.resolve({ files: [{
    path: "people/anna, cut out.png", fileId: savedId, file: made, kind: "File" as const, sizeBytes: 500,
    lengthMs: null, isSeeThrough: true, asVoice: false,
  }], refused: [], gone: [] }))
  const own = vi.fn(() => Promise.resolve(made))
  const tools = {
    state, install: vi.fn(() => installing), stop: vi.fn(() => Promise.resolve()),
    files: vi.fn(() => Promise.resolve({ folder: "/runtime", photograph: "/photo.onnx" })),
  }
  const done = Promise.withResolvers<PersonProgress>()
  const started = Promise.withResolvers<AbortSignal>()
  const events: PersonProgress[] = []
  const finish = Promise.withResolvers<undefined>()
  const render = vi.fn<ConstructorParameters<typeof PersonCutting>[0]["engine"]["person"]>(async (_job, news, signal) => {
    started.resolve(signal)
    news({ share: 0.5, secondsLeft: 5 })
    signal.addEventListener("abort", () => finish.reject(new Error("Stopped")), { once: true })
    await finish.promise
    news({ share: 1, secondsLeft: 0 })
  })
  const failed = vi.fn()
  const people = new PersonCutting({
    tools, files: {
      open: key => Promise.resolve(key === fileId ? source : key === madeId ? result : undefined),
      here: () => Promise.resolve({ [original]: { id: fileId, isMissing: false }, [made]: { id: madeId, isMissing: false } }),
      inspect: async path => path === source.path ? { ok: true, value: source } : { ok: false, problem: { code: "NotHere" } },
    },
    folder: { put, own },
    engine: { person: render },
    place: { write: (name, make) => make("/private/" + name), source: path => Promise.resolve(path) },
    newId: () => id,
    tell: event => {
      linkEventSchema.parse(event)
      events.push(event)
      if (event.status === "Completed" || event.status === "Failed" || event.status === "Stopped") done.resolve(event)
    },
    failed,
  })
  return { people, events, tools, started, finish, done, render, put, own, failed }
}

test("the agent asks, the founder alone approves, the agent polls and its own run adds the result", async () => {
  const { people, events, tools, started, finish, done, put, own, render } = fixture(missing)
  const ask = () => people.agent(agent, project, "run", signal)
  expect(await ask()).toMatchObject({ status: "NeedsDownload", fileName: "anna.jpg", photograph: true })
  expect(tools.install).not.toHaveBeenCalled()
  expect(render).not.toHaveBeenCalled()
  people.pageCame()
  expect(events.at(-1)).toMatchObject({ id, status: "NeedsDownload" })
  expect(people.install(true)).toEqual({ ok: true, value: installing })
  expect(tools.install).toHaveBeenCalledOnce()
  tools.state = ready
  people.toolsChanged(ready)
  await started.promise
  expect(await ask()).toMatchObject({ id, status: "Running", share: 0.5, secondsLeft: 5 })
  finish.resolve(undefined)
  expect(await done.promise).toMatchObject({ status: "Completed", fileId: savedId, file: { id: madeId } })
  expect(await ask()).toMatchObject({ status: "Completed", file: made, fileId: savedId, path: "people/anna, cut out.png" })
  expect(put).toHaveBeenCalledWith({ projectId, runId: "run", from: "/private/anna, cut out.png", to: "people" }, expect.any(AbortSignal))
  expect(own).not.toHaveBeenCalled()
  expect(render).toHaveBeenCalledOnce()
  expect(JSON.stringify(events)).not.toContain("/private/")
})

test("a founder's result is owned by the project but the page is the one that registers it", async () => {
  const { people, done, finish, own, put } = fixture()
  expect(await people.begin({ projectId, fileId, id })).toMatchObject({ ok: true, value: { status: "Waiting" } })
  finish.resolve(undefined)
  const progress = await done.promise
  expect(progress).toMatchObject({ status: "Completed", file: { id: madeId, fingerprint: made }, path: "anna, cut out.png" })
  expect(progress.fileId).toBeUndefined()
  expect(own).toHaveBeenCalledWith(projectId, "/private/anna, cut out.png", expect.any(AbortSignal))
  expect(put).not.toHaveBeenCalled()
})

test.each([false, true])("declining before or during the download stops the job, approved %s", async approved => {
  const { people, tools, render } = fixture(missing)
  await people.agent(agent, project, "run", signal)
  if (approved) people.install(true)
  expect(await people.stop(id)).toMatchObject({ ok: true, value: { status: "Stopped" } })
  expect(tools.stop).toHaveBeenCalledTimes(approved ? 1 : 0)
  people.toolsChanged(ready)
  expect(await people.agent(agent, project, "run", signal)).toMatchObject({ status: "Stopped" })
  expect(render).not.toHaveBeenCalled()
})

test("stopping an active cut leaves no copy and never retries on the processor", async () => {
  const { people, put, started, render } = fixture()
  await people.agent({ projectId, path: source.path }, project, "run", signal)
  const running = await started.promise
  await people.stop(id)
  await people.stopAll()
  expect(running.aborted).toBe(true)
  expect(render).toHaveBeenCalledOnce()
  expect(put).not.toHaveBeenCalled()
})

test("a native crash is retried once on the processor, even when the project is closed", async () => {
  const { people, render, finish, done } = fixture()
  render.mockRejectedValueOnce(new Error("Driver"))
  const progress = await people.agent(agent, project, "run", signal)
  expect(progress).toMatchObject({ status: "Running", secondsLeft: 5 })
  expect(render.mock.calls.map(([job]) => job.useCpu)).toEqual([false, true])
  finish.resolve(undefined)
  expect((await done.promise).status).toBe("Completed")
})
