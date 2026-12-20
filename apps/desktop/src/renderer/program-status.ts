/**
 * The Program Status Protocol, revision 0.4: a program tells its terminal what it does. Codex always does, and Claude Code
 * once the terminal answered that it listens. See https://www.superlogical.com/rex/docs/build/program-status
 */
export const PROGRAM_STATUS = 7501

const QUESTION = "?"
/** The answer to that question. */
export const SUPPORTED = `\x1b]${PROGRAM_STATUS};?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\`

/** Waiting means that nothing goes on before the member answered. */
export type Activity = "working" | "waiting" | "resting"

const ACTIVITY: Readonly<Record<string, Activity>> = { working: "working", blocked: "waiting", idle: "resting", done: "resting", error: "resting" }

/** What the programs of one terminal said last. Several can share it, each under an id of its own. */
export class ProgramStatus {
  readonly #records = new Map<string, Activity>()
  readonly #report: (activity: Activity | undefined) => void

  constructor(report: (activity: Activity | undefined) => void) {
    this.#report = report
  }

  /** Answers true when the program asks whether anybody listens. Words that don't fit change nothing. */
  hear(words: string): boolean {
    if (words === QUESTION) return true
    const fields = new Map(words.split(":").map(field => {
      const [name = "", ...value] = field.split("=")
      return [name, value.join("=")]
    }))
    const [state, id] = [fields.get("state") ?? "", fields.get("id")]
    const activity = Object.hasOwn(ACTIVITY, state) ? ACTIVITY[state] : undefined
    if (activity) this.#records.set(id ?? "", activity)
    else if (state !== "clear") return false
    else if (id === undefined) this.#records.clear()
    else this.#records.delete(id)
    this.#tell()
    return false
  }

  forget(): void {
    this.#records.clear()
    this.#tell()
  }

  #tell(): void {
    const all = [...this.#records.values()]
    this.#report((["waiting", "working", "resting"] as const).find(activity => all.includes(activity)))
  }
}
