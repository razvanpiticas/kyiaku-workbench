import type { AgentState } from "@workbench/contracts"

/**
 * The Program Status Protocol, revision 0.4: a program tells its terminal what it does. Codex always does, and Claude Code
 * once the terminal answered that it listens. See https://www.superlogical.com/rex/docs/build/program-status
 */
export const PROGRAM_STATUS = 7501

const QUESTION = "?"
/** The answer to that question. */
export const SUPPORTED = `\x1b]${PROGRAM_STATUS};?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\`

/** Waiting means that nothing goes on before the member answered. Failed means that it has nothing to do, because it couldn't go on. */
export type Activity = NonNullable<AgentState["activity"]>

/** What a program said last. */
export interface Said {
  readonly activity: Activity
  /** Its own words about a failure. */
  readonly message?: string
}

const ACTIVITY: Readonly<Record<string, Activity>> = { working: "working", blocked: "waiting", idle: "resting", done: "resting", error: "failed" }
/** Claude Code without a sign-in says that it is blocked. No answer in its tab lets it go on, so it failed. */
const SIGNED_OUT = "auth"
/** What counts first when several programs share a terminal. */
const FIRST: readonly Activity[] = ["waiting", "working", "failed", "resting"]

/** What the programs of one terminal said last. Several can share it, each under an id of its own. */
export class ProgramStatus {
  readonly #records = new Map<string, Said>()
  readonly #report: (said: Said | undefined) => void
  #speaks = false

  constructor(report: (said: Said | undefined) => void) {
    this.#report = report
  }

  /** Whether a program here told anything of itself, or asked whether anybody listens. Another one never will. */
  get speaks(): boolean {
    return this.#speaks
  }

  /** Answers true when the program asks whether anybody listens. Words that don't fit change nothing. */
  hear(words: string): boolean {
    if (words === QUESTION) {
      this.#speaks = true
      return true
    }
    const fields = new Map(words.split(":").map(field => {
      const [name = "", ...value] = field.split("=")
      return [name, value.join("=")]
    }))
    const [state, id] = [fields.get("state") ?? "", fields.get("id")]
    const known = Object.hasOwn(ACTIVITY, state) ? ACTIVITY[state] : undefined
    if (known) this.#records.set(id ?? "", saidBy(known === "waiting" && fields.get("kind") === SIGNED_OUT ? "failed" : known, fields.get("msg")))
    else if (state !== "clear") return false
    else if (id === undefined) this.#records.clear()
    else this.#records.delete(id)
    this.#speaks = true
    this.#tell()
    return false
  }

  forget(): void {
    this.#records.clear()
    this.#speaks = false
    this.#tell()
  }

  #tell(): void {
    const all = [...this.#records.values()]
    this.#report(FIRST.map(activity => all.find(said => said.activity === activity)).find(said => said !== undefined))
  }
}

/** The message of a question or of work is nobody's business here, so only that of a failure is read. */
function saidBy(activity: Activity, encoded: string | undefined): Said {
  const message = activity === "failed" && encoded ? textOf(encoded) : ""
  return message === "" ? { activity } : { activity, message }
}

/** The protocol sends text as base64. Nothing comes back for something else. */
function textOf(encoded: string): string {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(encoded), letter => letter.charCodeAt(0))).trim()
  } catch {
    return ""
  }
}
