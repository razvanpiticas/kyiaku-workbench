import type { LinkEvent, LinkInput, Result } from "@workbench/contracts"

type AgentLook = Extract<LinkEvent, { kind: "agentLook" }>
type Outcome = { readonly drawn: LinkInput<"look.done">["moments"] } | { readonly failed: Omit<LinkInput<"look.failed">, "request"> } | undefined

/** One picture of the finished video, as the page drew it. */
export interface SeenMoment {
  /** When it stands in the video. */
  readonly atMs: number
  /** Whether the video is over by the moment that was asked for: then this is its last picture. */
  readonly isAfterTheEnd: boolean
  readonly jpeg: Uint8Array
}

interface Look {
  readonly event: AgentLook
  /** By their place among the moments. */
  readonly pictures: Map<number, Uint8Array>
  readonly ended: (outcome: Outcome) => void
}

interface AgentLooksDependencies {
  readonly tell: (event: AgentLook) => void
  /** An agent waits for pictures now, or none does any more. */
  readonly changed: () => void
  /** Names a request. A page can send pictures only for one that it was asked for. */
  readonly newId: () => string
}

/** The page may have to open the project and wait for a copy of a file first. */
const DRAWN_WITHIN_MS = 60_000

/** Has the open page draw moments of a project for an agent, as it draws them for an export, and collects what it sends. */
export class AgentLooks {
  readonly #deps: AgentLooksDependencies
  readonly #asked = new Map<string, Look>()

  constructor(deps: AgentLooksDependencies) {
    this.#deps = deps
  }

  /** Whether an agent waits for pictures. */
  get isLooking(): boolean {
    return this.#asked.size > 0
  }

  async look(projectId: string, momentsMs: readonly number[], signal: AbortSignal): Promise<Result<readonly SeenMoment[]>> {
    const { promise: finished, resolve } = Promise.withResolvers<Outcome>()
    const event: AgentLook = { kind: "agentLook", projectId, momentsMs: [...momentsMs], request: this.#deps.newId() }
    const pictures = new Map<number, Uint8Array>()
    this.#asked.set(event.request, { event, pictures, ended: resolve })
    this.#deps.changed()
    const late = setTimeout(() => resolve(undefined), DRAWN_WITHIN_MS)
    const gaveUp = () => resolve(undefined)
    signal.addEventListener("abort", gaveUp, { once: true })
    try {
      this.#deps.tell(event)
      const outcome = await finished
      if (!outcome) return refusal("timeout", "The project didn't draw it in time. Ask for fewer moments, or look at the project with the founder.")
      if ("failed" in outcome) return refusal("invalid", reasonOf(outcome.failed))
      const seen = outcome.drawn.flatMap((moment, place) => {
        const jpeg = pictures.get(place)
        return jpeg ? [{ ...moment, jpeg }] : []
      })
      return seen.length === momentsMs.length ? { ok: true, value: seen } : refusal("invalid", reasonOf({ why: "CantDraw", fileName: null }))
    } finally {
      clearTimeout(late)
      signal.removeEventListener("abort", gaveUp)
      this.#asked.delete(event.request)
      this.#deps.changed()
    }
  }

  /** Takes one picture from the page, by its place among the moments. Answers false for one that nobody waits for. */
  take(request: string, place: number, jpeg: Uint8Array): boolean {
    const look = this.#asked.get(request)
    if (!look || place >= look.event.momentsMs.length) return false
    look.pictures.set(place, jpeg)
    return true
  }

  /** The page sent everything. Answers false when nobody waits any more, as `failed` does. */
  done({ request, moments }: LinkInput<"look.done">): boolean {
    return this.#end(request, { drawn: moments })
  }

  failed({ request, ...failed }: LinkInput<"look.failed">): boolean {
    return this.#end(request, { failed })
  }

  /** Another page came, which doesn't know what the one before it was asked for. */
  pageCame(): void {
    for (const { event } of this.#asked.values()) this.#deps.tell(event)
  }

  #end(request: string, outcome: Outcome): boolean {
    const look = this.#asked.get(request)
    look?.ended(outcome)
    return look !== undefined
  }
}

function reasonOf({ why, fileName }: Omit<LinkInput<"look.failed">, "request">): string {
  switch (why) {
    case "NotOpen":
      return "The project was closed before it was drawn. Ask again."
    case "FileMissing":
      return `${fileName ?? "A file of this project"} isn't where it was on this computer. Ask the founder to open the project and press Find it.`
    case "CantDraw":
      return "This computer couldn't draw the picture. Try again."
  }
}

function refusal(code: "timeout" | "invalid", reason: string): Result<never> {
  return { ok: false, error: { code, reason, recovery: "review" } }
}
