import { MOST_SAID } from "@workbench/contracts"
import type { IBuffer } from "@xterm/xterm"

/** As much of an agent's own words as the product keeps. It counts a sign of two units, such as an emoji, as two, and one is never cut in half. */
export function shortened(words: string): string {
  return words.slice(0, MOST_SAID).replace(/[\uD800-\uDBFF]$/, "")
}

/** Codex goes on trying for as long as it has no connection, and says of itself that it works. Its status row alone tells: "• Reconnecting... waiting for network (3m 19s • esc to interrupt)". */
const OFFLINE = /^\W{0,3}Reconnecting\.\.\. [^(]*\(\d/

/** Whether an agent waits for the network, as its status row says. What it writes about that is no such row: that one counts the time. */
export function isOfflineOnScreen(screen: IBuffer): boolean {
  return rowsOn(screen).some(row => OFFLINE.test(row))
}

/** Codex can ask without stopping: it sleeps or does something else until the answer comes, and says of itself that it works. Two rows above its line tell: "? 1 question", "shift+← to answer". */
const QUESTIONS = /^\s+\? \d+ questions?$/
const TO_ANSWER = /^\s+\S+ to answer$/

/** Whether a question of an agent that goes on meanwhile stands open. */
export function asksOnScreen(screen: IBuffer): boolean {
  const rows = rowsOn(screen).map(row => row.trimEnd())
  return rows.some((row, at) => QUESTIONS.test(row) && TO_ANSWER.test(rows[at + 1] ?? ""))
}

/** Codex says of itself only that it failed. The reason stands on its screen, behind this sign. */
const FAILURE = "■"

/** The last failure that an agent wrote on its screen, up to the next empty row, as one line. */
export function failureOnScreen(screen: IBuffer): string | undefined {
  const rows = rowsOn(screen)
  const first = rows.findLastIndex(row => row.startsWith(FAILURE))
  if (first === -1) return undefined
  const end = rows.findIndex((row, at) => at > first && row.trim() === "")
  return rows.slice(first, end === -1 ? undefined : end).join(" ").slice(FAILURE.length).replace(/\s+/g, " ").trim()
}

function rowsOn(screen: IBuffer): string[] {
  return Array.from({ length: screen.length - screen.baseY }, (_, at) => screen.getLine(screen.baseY + at)?.translateToString(true) ?? "")
}
