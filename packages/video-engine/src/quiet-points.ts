import type { HeardWord, RoughWord } from "./listen.ts"
import { calmLevel, LEVEL_MS, STEPS_FOR_A_DECIBEL, type Levels } from "./loudness.ts"

/** Everything here counts in the steps of the loudness, 10 ms each, from the beginning of the part. */

/** How far from its heard time the edge of a word may lie, and a silence beside it. */
const REACH = { touching: 12, silence: 30 } as const
/** The program tells an edge this much too early. */
const EARLY = 4
/** An edge is seldom further than this from its heard time. */
const USUAL_DISTANCE = 4
/** Sound that is this much louder makes a place half as good as a distance does that is just usual. */
const LOUDER = 10 * STEPS_FOR_A_DECIBEL
/** A quiet place at least this long parts two words. Shorter ones are also in the middle of a word, before a "p" or a "t". */
const SHORTEST_GAP = 10
/** So many gaps with a click or a breath between them may still be one silence. */
const GAPS_IN_A_SILENCE = 3
const NOISE_IN_A_SILENCE = 0.2
/** What it costs that two words meet in the middle of a silence, which should lie between them. */
const DIVIDED_SILENCE = 3
/** Quiet that a word may hold, and what each further step of it costs. */
const QUIET_IN_A_WORD = 8
const MORE_QUIET_IN_A_WORD = 0.3
/** How much it counts that a word takes as long as its letters let expect. People draw words out, and never hurry one alone. */
const OTHER_LENGTH = 4
const DRAWN_OUT = 0.5
/** How far from its edge a point may move for a quieter moment: where two words touch, and in the silence beside a word. */
const MOVES = { touching: 2, silence: 12 } as const
/** A sustained rise above the room, separated from its neighbours by a dip of at least six decibels. */
const PULSE = { steps: 2, apart: 2, above: 10 * STEPS_FOR_A_DECIBEL, dip: 6 * STEPS_FOR_A_DECIBEL } as const

const LETTERS = /[\p{L}\p{N}]/gu

/** Where one word may end and the next one begin: in one step, or on both sides of a silence. */
interface Edge {
  /** The first step after the word before. */
  readonly end: number
  /** The first step of the word after. */
  readonly start: number
  readonly isSilence: boolean
  readonly cost: number
}

type CutPoint = Pick<Edge, "start" | "end">

interface Silence {
  readonly from: number
  readonly to: number
}

/**
 * Finds where every word begins and ends, so a cut of whole words takes them whole and nothing of their neighbours.
 *
 * The program that hears knows this only roughly. So all edges of a part are chosen together: near their heard times, in quiet
 * places, with every silence between two words rather than in one, and each word about as long as its letters let expect.
 * Then each edge moves to the quietest moment beside it. Two words that touch share one point.
 *
 * @param levels How loud the whole recording is.
 * @param part The stretch of it in which the words were heard. No point lies outside.
 */
export function atQuietPoints(words: readonly RoughWord[], levels: Levels, part: { readonly fromMs: number, readonly toMs: number }): HeardWord[] {
  if (words.length === 0) return []
  const firstStep = Math.ceil(part.fromMs / LEVEL_MS)
  const sound = levels.subarray(firstStep, Math.floor(part.toMs / LEVEL_MS))
  const calm = calmLevel(sound)
  const edges = chosenEdges(words, sound, firstStep * LEVEL_MS, calm)
  const points = edges.map((edge, at) => pointsOf(edge, edges[at - 1], edges[at + 1], sound))
  recoverShortWords(words, edges, points, sound, firstStep, calm)
  const timeOf = (step: number): number => (firstStep + step) * LEVEL_MS + LEVEL_MS / 2
  return words.map(({ text, sentence }, at) => {
    const [before, after] = [points[at], points[at + 1]]
    if (!before || !after) throw new Error("A word has no edges")
    const edge = edges[at]
    const startMs = timeOf(before.start)
    const endMs = timeOf(after.end)
    const saidMs = edge?.isSilence ? Math.min(endMs - 1, (firstStep + edge.start) * LEVEL_MS) : startMs
    return { text, startMs, saidMs, endMs, sentence }
  })
}

/** The cheapest row of edges: one before each word, and one after the last. */
function chosenEdges(words: readonly RoughWord[], sound: Levels, firstMs: number, calm: number): Edge[] {
  const silences = silencesIn(sound, calm)
  const costOf = wordCosts(words, sound, calm)
  // Many words at one time need more room than usual.
  for (let wider = 1; ; wider *= 2) {
    const edges = Array.from({ length: words.length + 1 }, (_, at) => edgesNear(words[at - 1], words[at], { wider, firstMs, sound, calm, silences }))
    const chosen = cheapestRow(edges, costOf)
    if (chosen) return chosen
    if (wider * REACH.touching > sound.length) throw new Error(`${words.length} words don't fit into ${sound.length * LEVEL_MS} ms`)
  }
}

function silencesIn(sound: Levels, calm: number): Silence[] {
  const found: Silence[] = []
  let from = 0
  for (let at = 0; at <= sound.length; at += 1) {
    if ((sound[at] ?? Infinity) <= calm) continue
    if (at - from >= SHORTEST_GAP) found.push({ from, to: at })
    from = at + 1
  }
  return found
}

/** What it costs that a word goes from one step to another. */
function wordCosts(words: readonly RoughWord[], sound: Levels, calm: number): (word: number, from: number, to: number) => number {
  const quietBefore = new Uint32Array(sound.length + 1)
  for (const [at, level] of sound.entries()) quietBefore[at + 1] = (quietBefore[at] ?? 0) + (level <= calm ? 1 : 0)
  const letters = words.map(({ text }) => Math.max(1, text.match(LETTERS)?.length ?? 0))
  // How fast somebody speaks shows in the words themselves, in every language and writing.
  const forALetter = words.map(({ startMs, lastLetterMs }, at) => (lastLetterMs - startMs) / LEVEL_MS / (letters[at] ?? 1)).sort((a, b) => a - b)
  const usual = Math.max(1, forALetter[Math.floor(forALetter.length / 2)] ?? 1)
  return (word, from, to) => {
    const quiet = (quietBefore[to] ?? 0) - (quietBefore[from] ?? 0)
    const longer = Math.log((to - from) / (usual * (letters[word] ?? 1)))
    return OTHER_LENGTH * longer * longer * (longer > 0 ? DRAWN_OUT : 1) + MORE_QUIET_IN_A_WORD * Math.max(0, quiet - QUIET_IN_A_WORD)
  }
}

interface Surroundings {
  /** How many times further than usual an edge may lie. */
  readonly wider: number
  readonly firstMs: number
  readonly sound: Levels
  readonly calm: number
  readonly silences: readonly Silence[]
}

/** All places for the edge between two words, or beside the first or the last one. */
function edgesNear(before: RoughWord | undefined, after: RoughWord | undefined, { wider, firstMs, sound, calm, silences }: Surroundings): Edge[] {
  const stepOf = (ms: number | undefined): number | undefined => ms === undefined ? undefined : (ms - firstMs) / LEVEL_MS
  // The next word may begin at the last letter already: the time of a mark behind it belongs to either.
  const said = stepOf(before?.lastLetterMs)
  const ended = stepOf(before?.endMs)
  const begun = stepOf(after?.startMs)
  const farFrom = (heard: number | undefined, place: number): number => heard === undefined ? 0 : distanceCost(place, Math.min(said ?? heard, heard), heard)
  const first = Math.min(said ?? Infinity, begun ?? Infinity)
  const last = Math.max(ended ?? -Infinity, begun ?? -Infinity)

  const near = silences.filter(({ from, to }) => to >= first - wider * REACH.silence && from <= last + wider * REACH.silence)
  const reach = wider * REACH.touching
  const edges: Edge[] = []
  for (let at = Math.max(0, Math.floor(first - reach)); at <= Math.min(sound.length - 1, last + reach); at += 1) {
    // A long silence that the voice detection took out lies between the two times.
    if (ended !== undefined && begun !== undefined && at > ended + reach && at < begun - reach) continue
    const louder = Math.max(0, (sound[at] ?? 0) - calm) / LOUDER
    const divided = near.some(({ from, to }) => at >= from && at < to) ? DIVIDED_SILENCE : 0
    edges.push({ end: at, start: at, isSilence: false, cost: farFrom(ended, at - EARLY) + farFrom(begun, at - EARLY) + louder + divided })
  }
  for (const [at, { from }] of near.entries()) {
    let quiet = 0
    for (const silence of near.slice(at, at + GAPS_IN_A_SILENCE)) {
      quiet += silence.to - silence.from
      const noise = silence.to - from - quiet
      edges.push({ end: from, start: silence.to, isSilence: true, cost: farFrom(ended, from) + farFrom(begun, silence.to) + NOISE_IN_A_SILENCE * noise })
    }
  }
  return edges
}

/** Grows ever slower, because a time that is far off is wrong altogether. */
function distanceCost(place: number, from: number, to: number): number {
  const distance = Math.max(0, from - place, place - to) / USUAL_DISTANCE
  return Math.log1p(distance * distance)
}

/** Chooses one edge at each place so that all of them and the words between cost least. Undefined when a word would get no time. */
function cheapestRow(edges: readonly (readonly Edge[])[], costOf: (word: number, from: number, to: number) => number): Edge[] | undefined {
  const [first = [], ...later] = edges
  let costs = first.map(({ cost }) => cost)
  let before = first
  const cameFrom = later.map((here, word) => {
    const best = here.map(() => -1)
    const sums = here.map((edge, at) => {
      let least = Infinity
      for (const [from, { start }] of before.entries()) {
        if (start >= edge.end) continue
        const sum = (costs[from] ?? Infinity) + costOf(word, start, edge.end)
        if (sum >= least) continue
        least = sum
        best[at] = from
      }
      return least + edge.cost
    })
    before = here
    costs = sums
    return best
  })
  const least = costs.reduce((most, cost) => Math.min(most, cost), Infinity)
  if (least === Infinity) return undefined
  const row: Edge[] = []
  let at = costs.indexOf(least)
  for (let place = edges.length - 1; place >= 0; place -= 1) {
    const edge = edges[place]?.[at]
    if (!edge) throw new Error("The cheapest row of edges has a hole")
    row.unshift(edge)
    at = cameFrom[place - 1]?.[at] ?? 0
  }
  return row
}

/** The steps in which the word before ends and the word after begins: the quietest ones beside the edge, never past the middle of a word or silence. */
function pointsOf({ end, start, isSilence }: Edge, before: Edge | undefined, after: Edge | undefined, sound: Levels): CutPoint {
  if (isSilence) {
    const middle = Math.floor((end + start) / 2)
    return {
      end: quietest(sound, end, end, Math.min(end + MOVES.silence, middle)),
      start: quietest(sound, start - 1, Math.max(start - 1 - MOVES.silence, middle), start - 1),
    }
  }
  const from = Math.max(end - MOVES.touching, before ? Math.ceil((before.start + end) / 2) : 0)
  const to = Math.min(end + MOVES.touching, after ? Math.floor((start + after.end - 1) / 2) : sound.length - 1)
  const shared = quietest(sound, end, Math.min(from, end), Math.max(to, end))
  return { end: shared, start: shared }
}

interface Pulse {
  readonly from: number
  readonly to: number
  readonly peak: number
}

/** A single loud step might be a click. Count runs that last at least two steps. */
function pulsesIn(sound: Levels, from: number, to: number, calm: number): Pulse[] {
  const pulses: Pulse[] = []
  let began = from
  let peak = 0
  for (let at = from; at <= to; at += 1) {
    const level = sound[at] ?? 0
    if (at < to && level > calm + PULSE.above) {
      peak = Math.max(peak, level)
      continue
    }
    if (at - began >= PULSE.steps) pulses.push({ from: began, to: at, peak })
    began = at + 1
    peak = 0
  }
  return pulses
}

/** Use a distinct dip between two rises, within the usual reach of a cut between touching words. */
function cutBetween(sound: Levels, left: Pulse, right: Pulse, current: number): number | undefined {
  if (right.from - left.to < PULSE.apart) return undefined
  const nearest = Math.max(left.to, Math.min(current, right.from - 1))
  const at = quietest(sound, nearest, left.to, right.from - 1)
  if (Math.abs(at - current) > REACH.touching || (sound[at] ?? 0) + PULSE.dip > Math.min(left.peak, right.peak)) return undefined
  return at
}

/**
 * Two cuts can land in the same quiet stretch after a short word. Give it its sound back only when the
 * recogniser placed that pulse in the word, both neighbours retain a pulse and both new cuts have a clear dip.
 * A detected silence stays put. Each pass looks only at this word and its two neighbours.
 */
function recoverShortWords(words: readonly RoughWord[], edges: readonly Edge[], points: CutPoint[], sound: Levels, firstStep: number, calm: number): void {
  for (let at = 1; at < words.length - 1; at += 1) {
    const word = words[at]
    const before = points[at - 1]
    const start = points[at]?.start
    const end = points[at + 1]?.end
    const after = points[at + 2]
    if (!word || !before || start === undefined || end === undefined || !after) throw new Error("A word has no edges")
    if (edges[at]?.isSilence || edges[at + 1]?.isSilence || end - start > SHORTEST_GAP) continue

    const pulses = pulsesIn(sound, before.start, after.end, calm)
    const next = pulses.findIndex(pulse => pulse.to > start)
    const left = pulses[next - 2]
    const middle = pulses[next - 1]
    const right = pulses[next]
    if (!left || !middle || !right || right.from < end) continue
    if ((firstStep + middle.from) * LEVEL_MS < word.startMs || (firstStep + middle.to) * LEVEL_MS > word.lastLetterMs) continue

    const from = cutBetween(sound, left, middle, start)
    const to = cutBetween(sound, middle, right, end)
    if (from === undefined || to === undefined) continue
    points[at] = { start: from, end: from }
    points[at + 1] = { start: to, end: to }
  }
}

/** Of several the nearest one to the edge counts. */
function quietest(sound: Levels, edge: number, from: number, to: number): number {
  let best = edge
  for (let at = from; at <= to; at += 1) {
    const [here, least] = [sound[at] ?? 0, sound[best] ?? 0]
    if (here < least || (here === least && Math.abs(at - edge) < Math.abs(best - edge))) best = at
  }
  return best
}
