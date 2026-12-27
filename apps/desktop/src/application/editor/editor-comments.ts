/** A comment that the founder wrote about a video, and that the product has. */
export interface WrittenComment {
  readonly projectId: string
  readonly commentId: string
  /** What the founder calls it. */
  readonly number: number
}

/** Hands on every new comment to whoever wants to do something with it. */
export class EditorComments {
  readonly #listeners = new Set<(comment: WrittenComment) => void>()

  /** The product has a new comment. */
  written(comment: WrittenComment): void {
    for (const listener of this.#listeners) listener(comment)
  }

  /** Calls the listener for every comment from now on. The answer ends that. */
  hear(listener: (comment: WrittenComment) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }
}
