import { expect, test } from "vitest"

import { wordsOf } from "./whisper-listener.ts"

const LOG = "vad_segment_info: orig_start: 0.00, orig_end: 10.00, vad_start: 0.00, vad_end: 10.00"
const textOf = (...pieces: readonly string[]) => wordsOf(JSON.stringify({ transcription: [{ tokens: pieces.map((text, at) => ({ text, t_dtw: (at + 1) * 10 })) }] }), LOG, "en", { fromMs: 0 }).map(({ text }) => text)

test("the name of a sound is no word, and what is said around it keeps its time", () => {
  expect(textOf(" [", "Music", "]")).toEqual([])
  expect(textOf(" So", " (", "door", " closes", ")", " put", " it", ".")).toEqual(["So", "put", "it."])
  expect(textOf(" (", "never", " closed")).toEqual(["(never", "closed"])
  expect(wordsOf(JSON.stringify({ transcription: [{ tokens: [{ text: " [Music]", t_dtw: 100 }, { text: " Hi", t_dtw: 150 }] }] }), LOG, "en", { fromMs: 5_000 })).toEqual([{ text: "Hi", startMs: 6_000, lastLetterMs: 6_500, endMs: 6_500, sentence: 0 }])
})
