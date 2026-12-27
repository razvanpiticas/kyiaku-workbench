import { randomUUID } from "node:crypto"

/** What the product heard about the work of an agent on a project, beside the agent's own calls. */
export interface HeardOfWork {
  readonly run: string
  readonly what: string
  readonly said: Readonly<Record<string, unknown>>
}

/** An agent's work on projects of the video editor, as the product that edits videos has it. */
export class ProductVideos {
  /** Everything it heard from Workbench, in order. */
  readonly heard: HeardOfWork[] = []
  /** The runs in which something was changed, once for each change. */
  readonly edited: string[] = []

  /** Nothing comes back for a tool that is about something else. */
  use(tool: string, { editProjectId, runId = "" }: { readonly editProjectId?: string, readonly runId?: string }): unknown {
    if (tool === "start_run" && editProjectId !== undefined) return { id: randomUUID(), editProject: { id: editProjectId, name: "My video" }, operationCode: null }
    if (tool !== "make_edits") return undefined
    this.edited.push(runId)
    return { made: 1 }
  }

  /** Answers false for an address that names no work. */
  hear(path: string, body: string): boolean {
    const [, run, what] = /\/edit-projects\/[^/]+\/work\/([^/]+)\/(\w+)$/.exec(path) ?? []
    if (run === undefined || what === undefined) return false
    this.heard.push({ run, what, said: JSON.parse(body) as HeardOfWork["said"] })
    return true
  }
}
