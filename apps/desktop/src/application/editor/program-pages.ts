import type { LinkEvent } from "@workbench/contracts"

import type { PagePort } from "./video-engine.ts"

/** A window that nobody sees, in which the code of one thing of a look runs. */
export interface ClosedWindow {
  /** The way to its document. The page that asked for the window gets it. */
  readonly port: PagePort
  /** Ends it at once, also in the middle of something that never ends. */
  close(): void
}

export type WhyEnded = Extract<LinkEvent, { kind: "programs.ended" }>["why"]

export interface ClosedWindows {
  /** Rejects when the window can't open. @param ended Hears when it ends by itself, or is closed for the memory it takes. */
  open(document: string, ended: (why: WhyEnded) => void): Promise<ClosedWindow>
}

interface ProgramPagesDependencies {
  readonly windows: ClosedWindows
  /** Tells the page that asked for a window. */
  readonly tell: (page: object, event: Extract<LinkEvent, { kind: "programs.ended" }>) => void
}

/** So many windows has one page at a time. Six are for its films, two for a program that it tries. */
const MOST_FOR_A_PAGE = 8

/** One window, from when it was asked for. */
interface Asked {
  readonly page: object
  readonly window: Promise<ClosedWindow>
}

/** The windows of the programs that Benevox's pages draw with. Each belongs to the page that asked, and goes with it. */
export class ProgramPages {
  readonly #deps: ProgramPagesDependencies
  readonly #asked = new Map<string, Asked>()

  constructor(deps: ProgramPagesDependencies) {
    this.#deps = deps
  }

  /** Nothing when the page has as many as it may have, or left before the window was there. */
  async open(id: string, document: string, page: object): Promise<PagePort | undefined> {
    if (this.#asked.has(id)) throw new Error(`The window ${id} of a program is open already`)
    if ([...this.#asked.values()].filter(asked => asked.page === page).length >= MOST_FOR_A_PAGE) return undefined
    const asked: Asked = {
      page,
      window: this.#deps.windows.open(document, why => {
        if (this.#asked.get(id) !== asked) return
        this.#asked.delete(id)
        this.#deps.tell(page, { kind: "programs.ended", id, why })
      }),
    }
    this.#asked.set(id, asked)
    try {
      const { port } = await asked.window
      return this.#asked.get(id) === asked ? port : undefined
    } catch (error) {
      if (this.#asked.get(id) === asked) this.#asked.delete(id)
      throw error
    }
  }

  /** One that isn't open any more is closed already. A page closes its own alone. */
  close(id: string, page: object): void {
    if (this.#asked.get(id)?.page === page) void this.#end(id)
  }

  /** A page is gone, or was loaded anew. */
  left(page: object): void {
    for (const [id, asked] of [...this.#asked]) if (asked.page === page) void this.#end(id)
  }

  /** Workbench closes. They end one after the other: many processes that end at once hold up everything else. */
  async dispose(): Promise<void> {
    for (const id of [...this.#asked.keys()]) await this.#end(id)
  }

  /** One that is still opening is closed as soon as it is there. Whoever asked for it hears why it didn't open. */
  async #end(id: string): Promise<void> {
    const asked = this.#asked.get(id)
    this.#asked.delete(id)
    await asked?.window.then(window => window.close(), () => undefined)
  }
}
