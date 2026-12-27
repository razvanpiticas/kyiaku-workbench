import { MESSAGE_LIMITS, QUESTION_STATE, QUESTION_WAIT_MS, type ConsoleQuestion, type HostEvent, type QuestionInput, type Result } from "@workbench/contracts"

/** The questions of one session's agent. */
export interface SessionQuestions {
  /** Waits until the member pressed one of the options, the agent stopped waiting, or nobody answered in time. */
  ask(question: QuestionInput, signal: AbortSignal): Promise<Result<{ readonly answer: string }>>
}

interface QuestionsDependencies {
  /** The next place among the messages of the console. */
  readonly order: () => number
  readonly publish: (event: Extract<HostEvent, { type: "questions" }>) => void
  /** How long a question waits. Tests shorten it. */
  readonly waitMs?: number
}

interface Shelf {
  readonly session: string
  questions: ConsoleQuestion[]
  /** Ends the wait of each open question with the option's place. */
  readonly waiting: Map<string, (option: number | undefined) => void>
}

const UNANSWERED = "The member didn't press an answer. Ask again in words if it still matters."
const ENDED = "The question went away with the session."

/** Puts an agent's questions into the console as buttons, and gives the agent the answer that the member pressed. */
export class Questions {
  readonly #deps: QuestionsDependencies
  readonly #shelves = new Map<string, Shelf>()
  readonly #watchers = new Set<() => void>()

  constructor(deps: QuestionsDependencies) {
    this.#deps = deps
  }

  get state(): Extract<HostEvent, { type: "questions" }>[] {
    return [...this.#shelves.values()].map(stateOf)
  }

  /** Whether a question waits for the member in this session. */
  isOpen(session: string): boolean {
    return this.#shelves.get(session)?.questions.some(({ state }) => state === QUESTION_STATE.open) ?? false
  }

  /** Hears of every question that is asked or answered, until the returned function runs. */
  watch(watcher: () => void): () => void {
    this.#watchers.add(watcher)
    return () => { this.#watchers.delete(watcher) }
  }

  /** Another agent in the same tab starts without the questions of the last one. */
  begin(session: string): void {
    this.end(session)
    const shelf: Shelf = { session, questions: [], waiting: new Map() }
    this.#shelves.set(session, shelf)
    this.#announce(shelf)
  }

  /** Nobody waits for an answer in a tab that is gone. */
  end(session: string): void {
    const shelf = this.#shelves.get(session)
    if (!shelf) return
    this.#shelves.delete(session)
    for (const done of shelf.waiting.values()) done(undefined)
  }

  of(session: string): SessionQuestions {
    return { ask: (question, signal) => this.#ask(session, question, signal) }
  }

  /** The member pressed an option. A question that no longer waits stays as it is. */
  answer(id: string, option: number): void {
    const shelf = [...this.#shelves.values()].find(({ waiting }) => waiting.has(id))
    const question = shelf?.questions.find(question => question.id === id)
    if (!question || option >= question.options.length) return
    shelf?.waiting.get(id)?.(option)
  }

  async #ask(session: string, { question, options }: QuestionInput, signal: AbortSignal): Promise<Result<{ readonly answer: string }>> {
    const shelf = this.#shelves.get(session)
    if (!shelf) throw new Error("No agent is there to ask for")
    const asked: ConsoleQuestion = { id: crypto.randomUUID(), at: this.#deps.order(), question, options: [...options], state: QUESTION_STATE.open }
    shelf.questions = [...shelf.questions, asked].slice(-MESSAGE_LIMITS.kept)
    this.#announce(shelf)
    const limit = AbortSignal.any([signal, AbortSignal.timeout(this.#deps.waitMs ?? QUESTION_WAIT_MS)])
    const option = await new Promise<number | undefined>(resolve => {
      const done = (option: number | undefined) => {
        limit.removeEventListener("abort", stop)
        shelf.waiting.delete(asked.id)
        resolve(option)
      }
      const stop = () => done(undefined)
      shelf.waiting.set(asked.id, done)
      if (limit.aborted) stop()
      else limit.addEventListener("abort", stop, { once: true })
    })
    this.#set(shelf, asked.id, option === undefined ? { state: QUESTION_STATE.withdrawn } : { state: QUESTION_STATE.answered, answer: option })
    const answer = option === undefined ? undefined : options[option]
    if (answer !== undefined) return { ok: true, value: { answer } }
    if (this.#shelves.get(session) !== shelf) return { ok: false, error: { code: "cancelled", reason: ENDED, recovery: "review" } }
    return { ok: false, error: { code: signal.aborted ? "cancelled" : "timeout", reason: UNANSWERED, recovery: "review" } }
  }

  #set(shelf: Shelf, id: string, change: Pick<ConsoleQuestion, "state" | "answer">): void {
    shelf.questions = shelf.questions.map(question => question.id === id ? { ...question, ...change } : question)
    this.#announce(shelf)
  }

  /** A tab that is gone has no questions any more. */
  #announce(shelf: Shelf): void {
    if (this.#shelves.get(shelf.session) !== shelf) return
    this.#deps.publish(stateOf(shelf))
    for (const watcher of this.#watchers) watcher()
  }
}

function stateOf({ session, questions }: Shelf): Extract<HostEvent, { type: "questions" }> {
  return { type: "questions", session, questions }
}
