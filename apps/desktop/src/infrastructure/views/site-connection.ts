import type { WebContents } from "electron"
import { z } from "zod"

import { unlessAborted } from "../unless-aborted.ts"

const PROTOCOL = "1.3"

const frameTreeSchema = z.object({
  frameTree: z.object({ frame: z.object({ id: z.string(), loaderId: z.string(), url: z.string(), urlFragment: z.string().default(""), mimeType: z.string() }) }),
})

export interface SiteFrame {
  readonly id: string
  /** Changes with every new document. */
  readonly loader: string
  readonly url: string
  readonly mimeType: string
}

/** Chromium's own debugger on the page of one view. It opens no port, and everybody who needs it shares it. */
export class SiteConnection {
  readonly #contents: WebContents
  readonly #users = new Set<object>()

  constructor(contents: WebContents) {
    this.#contents = contents
  }

  /** Lets go of the page as soon as nobody uses it any more. */
  release(user: object): void {
    if (!this.#users.delete(user) || this.#users.size > 0) return
    if (!this.#contents.isDestroyed() && this.#contents.debugger.isAttached()) this.#contents.debugger.detach()
  }

  send(user: object, method: string, params: object, signal: AbortSignal): Promise<unknown> {
    const { debugger: connection } = this.#contents
    this.#users.add(user)
    if (!connection.isAttached()) connection.attach(PROTOCOL)
    return unlessAborted(connection.sendCommand(method, params), signal)
  }

  async frame(user: object, signal: AbortSignal): Promise<SiteFrame> {
    const { frameTree: { frame } } = frameTreeSchema.parse(await this.send(user, "Page.getFrameTree", {}, signal))
    return { id: frame.id, loader: frame.loaderId, url: `${frame.url}${frame.urlFragment}`, mimeType: frame.mimeType }
  }

  listen(listener: (method: string, params: unknown) => void): () => void {
    const { debugger: connection } = this.#contents
    const receive = (_event: unknown, method: string, params: unknown) => listener(method, params)
    connection.on("message", receive)
    return () => connection.off("message", receive)
  }
}
