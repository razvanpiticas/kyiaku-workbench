import type { IBuffer, IBufferCell, IBufferLine } from "@xterm/xterm"

/** The line in which an agent takes its next message, as it stands on the screen. */
export interface InputLine {
  /** Unread: the screen shows no such line, or one that takes something else than a message. */
  readonly holds: "Empty" | "Text" | "Unread"
  /** How many letters somebody typed there, blanks left out. An agent breaks a long line where it likes. */
  readonly letters: number
}

/** What Claude Code and Codex draw in the first column before a message. */
const PROMPTS = ["❯", "›"]
/** Claude Code closes its input with a line of these. */
const RULE = "─"
/** How the mark begins that Claude Code itself puts before a message while it is connected to an editor: the file that is open there, in brackets. */
const OPEN_IN_EDITOR = "[⧉"
/** The first column after the prompt. The next rows of the same message begin there too. */
const INDENT = 2

const UNREAD: InputLine = { holds: "Unread", letters: 0 }

/**
 * Reads the line at the cursor. Neither agent tells what stands in it, so this goes by what the member sees: a suggestion
 * is dim, and typed text is not. `tests/native/handing.spec.ts` proves it with the real agents.
 */
export function inputLine(screen: IBuffer): InputLine {
  const first = promptRow(screen)
  if (first === undefined) return UNREAD
  const signs = signsOf(screen.getLine(first))
  const typed = signs.filter((sign, at) => !isSuggested(sign, signs[at + 1]))
  if (signs.length > 0 && typed.length === 0) return { holds: "Empty", letters: 0 }
  const more = nextRows(screen, first).flatMap(row => signsOf(row))
  const letters = withoutMark([...typed, ...more].map(cell => cell.getChars()).join("")).length
  // A message may begin with empty rows. Without any, Codex shows its suggestion, and Claude Code's rule comes next.
  return { holds: letters === 0 && begins(screen.getLine(first + 1), RULE) ? "Empty" : "Text", letters }
}

/** The words behind the file that is open in the editor. A file's own name may hold brackets, as `[id].tsx` does. */
function withoutMark(words: string): string {
  if (!words.startsWith(OPEN_IN_EDITOR)) return words
  let opened = 0
  for (const [at, letter] of [...words].entries()) {
    if (letter === "[") opened += 1
    if (letter === "]") opened -= 1
    if (opened === 0) return [...words].slice(at + 1).join("")
  }
  return words
}

/** The row of the prompt that the cursor's row belongs to. */
function promptRow(screen: IBuffer): number | undefined {
  for (let at = screen.baseY + screen.cursorY; at >= screen.baseY; at -= 1) {
    const row = screen.getLine(at)
    if (PROMPTS.some(prompt => begins(row, prompt))) return at
    if (!isIndented(row)) return undefined
  }
  return undefined
}

/** The rows below the prompt's own, up to an empty one or to what the agent draws there itself. */
function nextRows(screen: IBuffer, first: number): IBufferLine[] {
  const rows: IBufferLine[] = []
  for (let at = first + 1; at < screen.length; at += 1) {
    const row = screen.getLine(at)
    if (!row || !isIndented(row) || signsOf(row).length === 0) break
    rows.push(row)
  }
  return rows
}

function begins(row: IBufferLine | undefined, sign: string): boolean {
  return row?.getCell(0)?.getChars() === sign
}

function isIndented(row: IBufferLine | undefined): boolean {
  return row?.translateToString(true, 0, INDENT).trim() === ""
}

/** What a row holds behind the prompt, without its blanks. */
function signsOf(row: IBufferLine | undefined): IBufferCell[] {
  return Array.from({ length: (row?.length ?? INDENT) - INDENT }, (_, at) => row?.getCell(INDENT + at))
    .filter(cell => cell !== undefined).filter(cell => cell.getChars().trim() !== "")
}

/** Claude Code draws its cursor as an inverse cell, also on the first letter of a suggestion, which then isn't dim. */
function isSuggested(sign: IBufferCell, next: IBufferCell | undefined): boolean {
  return Boolean(sign.isDim()) || Boolean(sign.isInverse() && next?.isDim())
}
