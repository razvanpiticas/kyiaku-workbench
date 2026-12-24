/** Sounds that carry no meaning. The largest model leaves most of them out, so they count neither as right nor as wrong. */
export const FILLERS: ReadonlySet<string> = new Set(["um", "umm", "uhm", "uh", "uhh", "er", "erm", "hm", "hmm", "mm", "mmm"])

export interface Compared {
  /** How many words the yardstick has. */
  readonly of: number
  /** Words that are missing, too many or others. */
  readonly wrong: number
}

/** Small letters without marks, one entry for each word. */
export function plainWords(texts: Iterable<string>): string[] {
  return [...texts].flatMap((text) => text.toLowerCase().replaceAll(/['’]/g, "").split(/[^\p{L}\p{N}]+/u)).filter((word) => word !== "")
}

export function withoutFillers(words: readonly string[]): string[] {
  return words.filter((word) => !FILLERS.has(word))
}

/** The word error rate's count: the fewest words to change, add or take out until both texts are the same. */
export function compareWords(yardstick: readonly string[], heard: readonly string[]): Compared {
  let above = Uint32Array.from({ length: heard.length + 1 }, (_, column) => column)
  for (const [row, right] of yardstick.entries()) {
    const line = new Uint32Array(heard.length + 1)
    line[0] = row + 1
    for (const [column, word] of heard.entries()) {
      const changed = (above[column] ?? 0) + (word === right ? 0 : 1)
      line[column + 1] = Math.min(changed, (above[column + 1] ?? 0) + 1, (line[column] ?? 0) + 1)
    }
    above = line
  }
  return { of: yardstick.length, wrong: above[heard.length] ?? 0 }
}
