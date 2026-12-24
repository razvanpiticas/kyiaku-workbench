import { z } from "zod"

import { FILLER_PROMPT } from "./fillers.ts"
import { HEARD_RATE, type HeardSpeech, type Listener, type RoughWord, type SoundPart } from "./listen.ts"
import { runProgram, type Ran } from "./run-program.ts"
import { wavOf } from "./wav.ts"

export interface WhisperPrograms {
  readonly program: string
  /** Holds the models. The program runs in it, because on Windows it can't read a path with letters such as Ș. */
  readonly folder: string
  /** A name in the folder. */
  readonly model: string
  /** What the program calls the parts of this model that know when a word is said. */
  readonly wordTimes: string
  /** A name in the folder. */
  readonly voiceDetection: string
  readonly threads: number
}

/** Speech without the silence around it. The program hears only these, one after the other. */
interface Span {
  readonly fromMs: number
  readonly toMs: number
  readonly heardFromMs: number
  readonly heardToMs: number
}

const Output = z.object({
  transcription: z.array(z.object({ tokens: z.array(z.object({ text: z.string(), t_dtw: z.number() })) })),
})

const Detected = z.object({ result: z.object({ language: z.string() }) })

type Token = z.infer<typeof Output>["transcription"][number]["tokens"][number]

const SPAN = /vad_segment_info: orig_start: ([\d.]+), orig_end: ([\d.]+), vad_start: ([\d.]+), vad_end: ([\d.]+)/g
/** Marks of the model itself, such as [_BEG_] and [_TT_250]. */
const OWN_MARK = /^\[_.+\]$/
/** Languages that write no spaces: there every piece of text is a word of its own. */
const WITHOUT_SPACES = new Set(["zh", "ja", "th", "lo", "my", "km", "bo", "yue"])
const ENDS_A_SENTENCE = /[.!?…。！？]["'”’)]*$/
/** The brackets around the name of a sound. */
const CLOSED_BY: ReadonlyMap<string, string> = new Map([["[", "]"], ["(", ")"]])
const HAS_A_LETTER = /[\p{L}\p{N}]/u

export class WhisperListener implements Listener {
  readonly #programs: WhisperPrograms

  constructor(programs: WhisperPrograms) {
    this.#programs = programs
  }

  async hear(sound: SoundPart, language: string, signal: AbortSignal): Promise<HeardSpeech> {
    const wav = wavOf(sound.samples, HEARD_RATE)
    const spoken = language === "auto" ? await this.#languageOf(wav, signal) : language
    const { wordTimes } = this.#programs
    const { output, log } = await this.#run(wav, signal, [
      "-l", spoken,
      // Without -nfa the program switches the word times off and says so only in its log.
      "-dtw", wordTimes, "-nfa",
      // One guess at each word instead of the five it usually weighs: half a word in a hundred worse, twice as fast.
      "-bs", "1", "-bo", "1",
      // It would write another language down as English "um"s.
      ...spoken === "en" ? ["--prompt", FILLER_PROMPT, "--carry-initial-prompt"] : [],
      "-ojf",
    ])
    return { language: spoken, words: wordsOf(output.toString("utf8"), log, spoken, sound) }
  }

  async #languageOf(wav: readonly Uint8Array[], signal: AbortSignal): Promise<string> {
    const { output } = await this.#run(wav, signal, ["-dl", "-oj"])
    return Detected.parse(JSON.parse(output.toString("utf8"))).result.language
  }

  #run(wav: readonly Uint8Array[], signal: AbortSignal, args: readonly string[]): Promise<Ran> {
    const { program, folder, model, voiceDetection, threads } = this.#programs
    // The language needs the voice detection too: it is told by the first half minute, which may hold a long silence.
    const common = ["-m", model, "-t", String(threads), "-ng", "--vad", "-vm", voiceDetection, "-f", "-", "-of", "-"]
    return runProgram({ file: program, args: [...common, ...args], folder, input: wav }, signal)
  }
}

/** Reads what the program wrote: the text with its times, and in its log the speech it found. */
export function wordsOf(output: string, log: string, language: string, { fromMs }: Pick<SoundPart, "fromMs">): RoughWord[] {
  const tokens = Output.parse(JSON.parse(output)).transcription.flatMap((line) => line.tokens).filter(({ text }) => !OWN_MARK.test(text))
  if (tokens.length > 0 && tokens.every(({ t_dtw }) => t_dtw < 0)) throw new Error("The speech program gave no word times")
  return putTogether(tokens, spansOf(log), WITHOUT_SPACES.has(language), fromMs)
}

function spansOf(log: string): Span[] {
  return [...log.matchAll(SPAN)].map(([, ...seconds]) => {
    const [fromMs = 0, toMs = 0, heardFromMs = 0, heardToMs = 0] = seconds.map((value) => Math.round(Number(value) * 1000))
    return { fromMs, toMs, heardFromMs, heardToMs }
  })
}

/**
 * Puts the pieces of the text together to words, and their times back on the recording. The program gives each piece the
 * time at which it ends, in a time of its own that leaves out the silence its voice detection took away. So a word goes
 * from the end of the piece before it to the end of its own last one, in the stretch of speech that holds its last letter. A
 * mark counts as the word's, and `lastLetterMs` tells where it begins.
 */
function putTogether(tokens: readonly Token[], spans: readonly Span[], withoutSpaces: boolean, partMs: number): RoughWord[] {
  const words: { text: string, fromMs: number, lastLetterMs: number, toMs: number }[] = []
  const soundNames = soundNamesIn(tokens)
  let endedMs = 0
  for (const token of tokens) {
    const { text, t_dtw } = token
    const last = words.at(-1)
    const isSaid = HAS_A_LETTER.test(text)
    const toMs = t_dtw * 10
    if (soundNames.has(token)) {
      endedMs = toMs
      continue
    }
    if (!last || (isSaid && (withoutSpaces || text.startsWith(" ")))) words.push({ text, fromMs: endedMs, lastLetterMs: toMs, toMs })
    else {
      last.text += text
      last.toMs = toMs
      if (isSaid) last.lastLetterMs = toMs
    }
    endedMs = toMs
  }
  let sentence = 0
  return words.map(({ text, fromMs, lastLetterMs, toMs }) => {
    const span = spans.find((one) => lastLetterMs <= one.heardToMs) ?? spans.at(-1)
    if (!span) throw new Error("The speech program wrote words and no speech")
    const word = { text: text.trim(), startMs: partMs + placeIn(span, fromMs), lastLetterMs: partMs + placeIn(span, lastLetterMs), endMs: partMs + placeIn(span, toMs), sentence }
    if (ENDS_A_SENTENCE.test(word.text)) sentence += 1
    return word
  })
}

/** The program also names what it hears besides speech, such as [Music] or (door closes). Nobody said that. */
function soundNamesIn(tokens: readonly Token[]): ReadonlySet<Token> {
  const names = new Set<Token>()
  let at = 0
  while (at < tokens.length) {
    const closing = CLOSED_BY.get(tokens[at]?.text.trim().charAt(0) ?? "")
    const last = closing === undefined ? -1 : tokens.findIndex(({ text }, place) => place >= at && text.includes(closing))
    for (const token of tokens.slice(at, last + 1)) names.add(token)
    at = Math.max(at, last) + 1
  }
  return names
}

function placeIn(span: Span, heardMs: number): number {
  return Math.min(span.toMs, span.fromMs + Math.max(0, heardMs - span.heardFromMs))
}
