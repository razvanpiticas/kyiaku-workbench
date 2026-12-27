import { MOST_SAID } from "@workbench/contracts"
import type { IBuffer } from "@xterm/xterm"

/** As much of an agent's own words as the product keeps. It counts a sign of two units, such as an emoji, as two, and one is never cut in half. */
export function shortened(words: string): string {
  return words.slice(0, MOST_SAID).replace(/[\uD800-\uDBFF]$/, "")
}

/** Codex says of itself only that it failed. The reason stands on its screen, behind this sign. */
const FAILURE = "■"

/** The last failure that an agent wrote on its screen, up to the next empty row, as one line. */
export function failureOnScreen(screen: IBuffer): string | undefined {
  const rows = Array.from({ length: screen.length - screen.baseY }, (_, at) => screen.getLine(screen.baseY + at)?.translateToString(true) ?? "")
  const first = rows.findLastIndex(row => row.startsWith(FAILURE))
  if (first === -1) return undefined
  const end = rows.findIndex((row, at) => at > first && row.trim() === "")
  return rows.slice(first, end === -1 ? undefined : end).join(" ").slice(FAILURE.length).replace(/\s+/g, " ").trim()
}
