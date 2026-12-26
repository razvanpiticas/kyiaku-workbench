import { expect, test, vi } from "vitest"

import type { RecordingFile } from "./file-kinds.ts"
import { LineUps } from "./line-ups.ts"

const file = (id: string): RecordingFile => ({
  kind: "Recording", id, name: `${id}.mp4`, path: `/videos/${id}.mp4`, changedAtMs: 1,
  facts: { fingerprint: id, sizeBytes: 1, lengthMs: 60_000, width: 1920, height: 1080, frameRate: 30, rotation: 0, isHdr: false, isCutOff: false, soundTracks: [{ index: 0, name: null }] },
})

test("a run that is stopped while its files are still looked up is over, and nothing listens for it", async () => {
  const opened = Promise.withResolvers<true>()
  const lineUp = vi.fn(() => Promise.resolve({ isLinedUp: false } as const))
  const lineUps = new LineUps({ files: { openRecording: async id => { await opened.promise; return file(id) } }, engine: { lineUp }, changed: () => undefined })
  const run = lineUps.lineUp({ recording: "week", track: 0, camera: "phone" })
  const allStopped = lineUps.stopAll()
  opened.resolve(true)
  expect(await run).toEqual({ ok: false, problem: { code: "Closed" } })
  await allStopped
  expect(lineUp).not.toHaveBeenCalled()
  // The next one is heard to its end.
  expect(await lineUps.lineUp({ recording: "week", track: 0, camera: "phone" })).toEqual({ ok: true, value: { isLinedUp: false } })
})
