import { expect, test } from "vitest"

import { lufsOfEnergy } from "./hear-file-job.ts"
import { VoiceTone } from "./voice-tone.ts"

test("silent and sufficiently quiet blocks leave audible loudness unchanged", () => {
  expect(lufsOfEnergy(new Float32Array(20).fill(1e-10))).toBeNull()
  expect(lufsOfEnergy(new Float32Array(10).fill(0.01))).toBeCloseTo(-20.691, 5)
  // The first four overlapping windows contribute. The two remaining windows fall below the relative gate.
  const input = Float32Array.of(1, 1, 1, 1, 0.0001, 0.0001, 0.0001, 0.0001, 0.0001)
  expect(lufsOfEnergy(input)).toBeCloseTo(10 * Math.log10(0.6250375) - 0.691, 5)
})

test("a stronger, higher word stands out, and only the sentence that rises by two semitones or more is marked", () => {
  const voice = new VoiceTone()
  const levels: number[] = []
  const from = 1_000
  const words = ["Shall", "we?", "We", "will."].map((text, index) => {
    const hz = index === 1 ? 200 : index === 3 ? 168 : 160
    const level = index === 1 ? 0.3 : 0.1
    const wave = Float32Array.from({ length: 200 * 48 * 2 }, (_, sample) =>
      level * Math.sin(Math.floor(sample / 2) * 2 * Math.PI * hz / 48_000))
    for (let at = 0; at < wave.length; at += 542) voice.take(wave.subarray(at, at + 542))
    for (let row = 0; row < 20; row += 1) levels.push(level)
    const fromMs = from + index * 200
    return { text, fromMs, toMs: fromMs + 200 }
  })
  const report = voice.tell(words, levels, from)
  expect(report.sentences).toEqual([
    { fromMs: 1_000, toMs: 1_400, risesAtEnd: true },
    { fromMs: 1_400, toMs: 1_800, risesAtEnd: false },
  ])
  expect(report.words[1]?.loudness).toBeCloseTo(0.3, 5)
  expect(report.words[1]?.stress).toBeGreaterThan(1.4)
  expect(report.words[0]?.stress).toBeLessThan(1)
})
