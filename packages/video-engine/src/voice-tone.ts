import type { JobValue } from "./jobs.ts"

/** One pitch estimate every 40 ms, downsampled six to one. */
const RATE = 8_000
const WINDOW = 40
const QUIET = 10 ** (-50 / 20)
interface Word {
  readonly text: string
  readonly fromMs: number
  readonly toMs: number
}

function pitch(values: Float32Array): number {
  let best = 0.6
  let period = 0
  for (let distance = Math.floor(RATE / 400); distance <= Math.ceil(RATE / 60); distance += 1) {
    let cross = 0, first = 0, second = 0
    for (let i = distance; i < values.length; i += 1) {
      const a = values[i] ?? 0
      const b = values[i - distance] ?? 0
      cross += a * b
      first += a * a
      second += b * b
    }
    const match = cross / Math.sqrt(first * second)
    if (match > best + 0.01 && first / values.length > QUIET ** 2) {
      best = match
      period = distance
    }
  }
  return period === 0 ? 0 : RATE / period
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)
const lastPitch = (values: number[]) => values.filter(hz => hz > 0)

export class VoiceTone {
  readonly #pitches: number[] = []
  readonly #wave = new Float32Array(RATE * WINDOW / 1_000)
  #at = 0
  #sum = 0

  take(values: Float32Array): void {
    for (let i = 0; i < values.length; i += 2) {
      this.#sum += ((values[i] ?? 0) + (values[i + 1] ?? 0)) / 12
      this.#at += 1
      if (this.#at % 6) continue
      this.#wave[this.#at / 6 - 1] = this.#sum
      this.#sum = 0
      if (this.#at === 6 * this.#wave.length) {
        this.#pitches.push(pitch(this.#wave))
        this.#at = 0
      }
    }
  }

  tell(spoken: readonly Word[], levels: readonly number[], from: number): Pick<JobValue<"hear">, "words" | "sentences"> {
    const heard = spoken.filter(word => word.toMs > from && word.fromMs < from + levels.length * 10)
    const tones = (begin: number, end: number) => lastPitch(this.#pitches.slice(Math.max(0, Math.floor((begin - from) / WINDOW)), Math.ceil((end - from) / WINDOW)))
    const loudness = heard.map(word => mean(levels.slice(Math.max(0, Math.floor((word.fromMs - from) / 10)), Math.ceil((word.toMs - from) / 10))))
    const frequency = heard.map(word => mean(tones(word.fromMs, word.toMs)))
    const words = heard.map((word, i) => {
      const beside = (list: number[]) => mean(list.slice(Math.max(0, i - 5), i + 6))
      const weight = (list: number[]) => beside(list) > 0 ? (list[i] ?? 0) / beside(list) : 1
      return { ...word, loudness: loudness[i] ?? 0, stress: Math.sqrt(weight(loudness) * weight(frequency)) }
    })
    const sentences = []
    let first = 0
    for (const [i, word] of heard.entries()) {
      if (i + 1 !== heard.length && !/[.!?…]["”’']?$/.test(word.text)) continue
      const fromMs = heard[first]?.fromMs ?? word.fromMs
      const last = tones(fromMs, word.toMs).slice(-400 / WINDOW)
      const starts = mean(last.slice(0, 3))
      const ends = mean(last.slice(-3))
      sentences.push({ fromMs, toMs: word.toMs, risesAtEnd: last.length >= 4 && starts > 0 && ends / starts >= 2 ** (2 / 12) })
      first = i + 1
    }
    return { words, sentences }
  }
}
