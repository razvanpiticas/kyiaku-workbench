import type { HeardWord } from "../src/listen.ts"
import { LEVEL_MS, quietLevel, STEPS_FOR_A_DECIBEL, type Levels } from "../src/loudness.ts"
import { quietStretches } from "../src/pauses.ts"
import { FILLERS, plainWords } from "./compare-words.ts"

export const CUT_KINDS = ["word", "sentence", "um"] as const
type CutKind = (typeof CUT_KINDS)[number]

/** What one cut does to the sound around it. */
export interface CutLoss {
  readonly kind: CutKind
  /** Sound of the words beside it that goes along. */
  readonly lostMs: number
  /** Sound of the cut words that stays. */
  readonly leftMs: number
  /** How loud the louder side of the join is, in decibels under loud speech. */
  readonly joinDecibels: number
}

/** A moment holds sound of a word when it is louder than the quiet of the recording and not this much quieter than the word. */
const HEARD_BESIDE_LOUDEST = 30 * STEPS_FOR_A_DECIBEL
/** Of all moments with speech so many are quieter than loud speech. */
const LOUD_SPEECH = 0.95
/** Quiet of this length lies between two words, never in one. */
const SILENCE_MS = 250
/** What a person doesn't hear. */
const UNHEARD_MS = 40

/** How many silences a recording has, and how many of them one word reaches over, so that no cut can end in them. */
export interface Silences {
  readonly all: number
  readonly inAWord: number
}

export function silencesAmong(heard: readonly HeardWord[], levels: Levels): Silences {
  const silences = quietStretches(levels, quietLevel(levels), SILENCE_MS).filter(({ startMs, endMs }) => startMs > 0 && endMs < levels.length * LEVEL_MS)
  const inAWord = silences.filter((silence) => heard.some(({ startMs, endMs }) => startMs < silence.startMs - UNHEARD_MS && endMs > silence.endMs + UNHEARD_MS))
  return { all: silences.length, inAWord: inAWord.length }
}

/** Cuts every word, every sentence and every "um" whose neighbours were heard too, each by itself, and tells what that does. */
export function lossesOf(right: readonly HeardWord[], heard: readonly HeardWord[], levels: Levels): CutLoss[] {
  const quiet = quietLevel(levels)
  const loud = levels.filter((level) => level > quiet).sort()
  const loudSpeech = loud[Math.floor(loud.length * LOUD_SPEECH)] ?? 0
  const heardAt = matchWords(right, heard)

  const soundMs = (word: HeardWord, fromMs: number, toMs: number): number => {
    const own = levels.subarray(Math.floor(word.startMs / LEVEL_MS), Math.ceil(word.endMs / LEVEL_MS))
    const heardOver = Math.max(quiet, own.reduce((most, level) => Math.max(most, level), 0) - HEARD_BESIDE_LOUDEST)
    let sum = 0
    for (let at = Math.floor(Math.max(word.startMs, fromMs) / LEVEL_MS); at * LEVEL_MS < Math.min(word.endMs, toMs); at += 1) {
      if ((levels[at] ?? 0) <= heardOver) continue
      sum += Math.min(word.endMs, toMs, (at + 1) * LEVEL_MS) - Math.max(word.startMs, fromMs, at * LEVEL_MS)
    }
    return sum
  }

  const cut = (kind: CutKind, first: number, last: number): CutLoss[] => {
    const [before, from, to, after] = [first - 1, first, last, last + 1].map((at) => heardAt.get(at))
    const [wordBefore, wordAfter] = [right[first - 1], right[last + 1]]
    // Where other words were heard beside it, this cut isn't the one that a person sees.
    if (from === undefined || to === undefined || before !== from - 1 || after !== to + 1 || !wordBefore || !wordAfter) return []
    const startMs = heard[from]?.startMs ?? 0
    const endMs = heard[to]?.endMs ?? 0
    const joined = Math.max(levels[Math.floor(startMs / LEVEL_MS) - 1] ?? 0, levels[Math.ceil(endMs / LEVEL_MS)] ?? 0)
    return [{
      kind,
      lostMs: soundMs(wordBefore, startMs, Infinity) + soundMs(wordAfter, 0, endMs),
      leftMs: right.slice(first, last + 1).reduce((sum, word) => sum + soundMs(word, 0, startMs) + soundMs(word, endMs, Infinity), 0),
      joinDecibels: (loudSpeech - joined) / STEPS_FOR_A_DECIBEL,
    }]
  }

  const sentences = [...Map.groupBy(right.keys(), (at) => right[at]?.sentence).values()].filter((words) => words.length > 1)
  return [
    ...right.flatMap(({ text }, at) => cut(isFiller(text) ? "um" : "word", at, at)),
    ...sentences.flatMap((words) => cut("sentence", Math.min(...words), Math.max(...words))),
  ]
}

function isFiller(text: string): boolean {
  return FILLERS.has(plainWords([text]).join(" "))
}

/** Which heard word each right one is: the longest row of same words in the same order. All "um"s count as the same. */
function matchWords(right: readonly HeardWord[], heard: readonly HeardWord[]): Map<number, number> {
  const plain = ({ text }: HeardWord): string => isFiller(text) ? "um" : plainWords([text]).join("")
  const [a, b] = [right.map(plain), heard.map(plain)]
  const rows = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  const most = (row: number, column: number): number => rows[row]?.[column] ?? 0
  for (let row = a.length - 1; row >= 0; row -= 1) {
    for (let column = b.length - 1; column >= 0; column -= 1) {
      const line = rows[row]
      if (line) line[column] = a[row] === b[column] ? most(row + 1, column + 1) + 1 : Math.max(most(row + 1, column), most(row, column + 1))
    }
  }
  const matched = new Map<number, number>()
  for (let row = 0, column = 0; row < a.length && column < b.length;) {
    if (a[row] === b[column]) matched.set(row++, column++)
    else if (most(row + 1, column) >= most(row, column + 1)) row += 1
    else column += 1
  }
  return matched
}
