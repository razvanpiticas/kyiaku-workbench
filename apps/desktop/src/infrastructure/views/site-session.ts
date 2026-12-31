import type { ProductDescriptor } from "@workbench/products"
import { session, type Cookie, type Session } from "electron"
import { z } from "zod"

import type { ProductChange } from "../access/runner-line.ts"
import { ownSession } from "../own-session.ts"
import { isSame, type Cookies, type Loan, type Pass, type SessionAnswer, type SiteRealm } from "../access/site-access.ts"

/** The sites answer null, or a session without a token, when nobody is signed in any more. */
const sessionSchema = z.object({ accessToken: z.string().min(1).optional() }).nullable()

const accountsSchema = z.object({ parkedSlots: z.array(z.number()) })
const parkedSchema = z.object({ subject: z.string() })
const activatedSchema = z.object({ subject: z.string(), leftSlot: z.number().nullable() })

const MISSING = 404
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

  /**
   * The site gives an access only to the account that it works as. So this switches the account in a copy of the site's
   * cookies, reads the access there, and switches back, which makes the site hand out the renewed sign-in of the borrowed
   * account. That one goes into the real cookies, because the one before it counts once. No page sees any of it.
   */
  async borrow(account: string, signal: AbortSignal): Promise<Loan | undefined> {
    const { id, origin, accounts, session: address } = this.#product
    const realm = realmOf(this.#product)
    const copy = ownSession(`${id}-borrowed`)
    const ask = async (url: string, change?: object) => {
      const answer = await copy.fetch(url, {
        signal, credentials: "include", cache: "no-store",
        ...(change && { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(change) }),
      })
      if (!answer.ok && answer.status !== MISSING) throw new Error(`${id} answered ${answer.status} about its accounts`)
      return answer
    }
    /** Makes the site work as the account in this place, and keep the one before. */
    const activate = async (slot: number) => {
      const answer = await ask(`${accounts}/${slot}/activate`, { currentAccount: "park" })
      return answer.ok ? activatedSchema.parse(await answer.json()) : undefined
    }
    try {
      await copy.clearStorageData({ storages: ["cookies"] })
      await Promise.all((await realm.cookies.get({ domain: new URL(origin).hostname })).map(cookie => put(copy, origin, cookie)))
      const list = await ask(accounts)
      if (!list.ok) return undefined
      for (const slot of accountsSchema.parse(await list.json()).parkedSlots) {
        const parked = await ask(`${accounts}/${slot}`)
        if (!parked.ok || parkedSchema.parse(await parked.json()).subject !== account) continue
        const taken = await activate(slot)
        // Without a way back the renewed sign-in would be lost, so nothing is renewed.
        if (taken?.subject !== account || taken.leftSlot === null) return undefined
        const answer = await ask(address)
        const accessToken = answer.ok ? sessionSchema.parse(await answer.json())?.accessToken : undefined
        const at = Date.parse(answer.headers.get("date") ?? "") || Date.now()
        await activate(taken.leftSlot)
        const path = new URL(`${accounts}/${slot}`).pathname
        const placeIn = async (where: Session) => (await where.cookies.get({ domain: new URL(origin).hostname })).find(cookie => cookie.path === path)
        const isKept = async () => await placeIn(realm) !== undefined
        const renewed = await placeIn(copy)
        // The member may have signed that account out meanwhile.
        if (!renewed || !await isKept()) return undefined
        await put(realm, origin, renewed)
        return accessToken === undefined ? undefined : { accessToken, at, isKept }
      }
      return undefined
    } finally {
      await copy.clearStorageData({ storages: ["cookies"] })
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

/** Sets a cookie as the site itself did. */
function put(where: Session, origin: string, { name, value, domain, hostOnly, path = "/", secure, httpOnly, sameSite, expirationDate }: Cookie): Promise<void> {
  return where.cookies.set({
    url: new URL(path, origin).href, name, value, path, sameSite, ...(secure !== undefined && { secure }), ...(httpOnly !== undefined && { httpOnly }),
    ...(!hostOnly && domain !== undefined && { domain }), ...(expirationDate !== undefined && { expirationDate }),
  })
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
