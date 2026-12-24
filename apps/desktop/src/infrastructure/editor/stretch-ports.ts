import { MessageChannelMain, type MessagePortMain } from "electron"

/** Gives encoded pieces to the engine one after the other. */
export class PieceSender {
  readonly #port: MessagePortMain
  #answered: PromiseWithResolvers<undefined> | undefined
  #isClosed = false

  constructor(port: MessagePortMain) {
    this.#port = port
    port.on("message", () => this.#answered?.resolve(undefined))
    port.on("close", () => {
      this.#isClosed = true
      this.#answered?.reject(new Error("The video engine closed the way for a stretch"))
    })
    port.start()
  }

  /** Resolves when the engine has the piece. */
  async give(piece: Uint8Array): Promise<void> {
    if (this.#isClosed) throw new Error("The video engine takes nothing more of this stretch")
    this.#answered = Promise.withResolvers()
    this.#port.postMessage(piece)
    await this.#answered.promise
  }

  close(): void {
    this.#port.close()
  }
}

/** The two ends of a way for pieces: one for the engine, one for whoever gives them. */
export function wayForPieces(): { readonly engine: MessagePortMain, readonly giver: MessagePortMain } {
  const { port1, port2 } = new MessageChannelMain()
  return { engine: port1, giver: port2 }
}
