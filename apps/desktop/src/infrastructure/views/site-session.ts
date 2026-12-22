import type { ProductDescriptor } from "@workbench/products"
import { session, type Session } from "electron"
import { z } from "zod"

import type { ProductChange } from "../access/runner-line.ts"
import { isSame, type Cookies, type Pass, type SessionAnswer, type SiteRealm } from "../access/site-access.ts"

/** The sites answer null, or a session without a token, when nobody is signed in any more. */
const sessionSchema = z.object({ accessToken: z.string().min(1).optional() }).nullable()

const SET_COOKIE = "set-cookie"
const HIDDEN = /;\s*httponly\s*(;|$)/i

/** The only browser storage a product's site can reach. */
export function partitionOf(product: string): string {
  return `persist:${product}`
}

/** Asks a product one question as the member who is signed in to its site, or changes one thing there. The token goes to the same product only. */
export function askAs({ accessToken }: Pass, product: ProductDescriptor, address: string, signal: AbortSignal, change?: ProductChange): Promise<Response> {
  const { method = "GET", body } = change ?? {}
  return realmOf(product).fetch(address, {
    method, signal, credentials: "omit", cache: "no-store",
    headers: { authorization: `Bearer ${accessToken}`, ...(body !== undefined && { "content-type": "application/json" }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
}

/** The browser storage of one product's site, read from outside its pages. */
export class ElectronRealm implements SiteRealm {
  readonly #product: ProductDescriptor

  constructor(product: ProductDescriptor) {
    this.#product = product
  }

  async cookies(): Promise<Cookies> {
    const cookies = await realmOf(this.#product).cookies.get({ url: this.#product.session })
    return new Map(cookies.flatMap(({ name, value, httpOnly }) => httpOnly ? [[name, value] as const] : []))
  }

  async ask(signal: AbortSignal): Promise<SessionAnswer> {
    const { id, session: address } = this.#product
    const realm = realmOf(this.#product)
    const sent = await this.cookies()
    let overtaken = false
    // The last moment before Chromium keeps the cookies of an answer. The site's own pages have a number, this request has none.
    realm.webRequest.onHeadersReceived({ urls: [address] }, ({ webContentsId, responseHeaders = {} }, decide) => {
      if (webContentsId !== undefined) return decide({})
      void this.cookies().then(cookies => {
        overtaken = !isSame(sent, cookies)
        decide(overtaken ? { responseHeaders: Object.fromEntries(Object.entries(responseHeaders).filter(([name]) => name.toLowerCase() !== SET_COOKIE)) } : {})
      })
    })
    try {
      const answer = await realm.fetch(address, { signal, credentials: "include", cache: "no-store" })
      if (!answer.ok) throw new Error(`${id} answered ${answer.status} about its session`)
      const accessToken = sessionSchema.parse(await answer.json())?.accessToken
      const cookies = withChanges(sent, answer.headers.getSetCookie())
      const isCurrent = !overtaken && isSame(cookies, await this.cookies())
      return { cookies: isCurrent ? cookies : undefined, accessToken, at: Date.parse(answer.headers.get("date") ?? "") || Date.now() }
    } finally {
      realm.webRequest.onHeadersReceived(null)
    }
  }

  onCookies(listener: () => void): void {
    realmOf(this.#product).cookies.on("changed", (_event, { httpOnly }) => {
      if (httpOnly) listener()
    })
  }

  keep(): Promise<void> {
    return realmOf(this.#product).cookies.flushStore()
  }
}

/** The cookies after an answer set some. One without a value is deleted. */
function withChanges(cookies: Cookies, changes: readonly string[]): Cookies {
  const changed = new Map(cookies)
  for (const change of changes.filter(text => HIDDEN.test(text))) {
    const [pair = ""] = change.split(";", 1)
    const [name, value] = [pair.slice(0, pair.indexOf("=")).trim(), pair.slice(pair.indexOf("=") + 1).trim()]
    if (value === "") changed.delete(name)
    else changed.set(name, value)
  }
  return changed
}

function realmOf({ id }: ProductDescriptor): Session {
  return session.fromPartition(partitionOf(id))
}
