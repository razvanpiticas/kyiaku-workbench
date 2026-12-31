import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { SignInUnread, SiteAccess, type Cookies, type Loan, type SessionAnswer, type SiteRealm } from "../../apps/desktop/src/infrastructure/access/site-access.ts"
import { MEMBER, OTHER_MEMBER, tokenOf, type FakeAccount } from "../fixtures/product-realm.ts"

const signal = new AbortController().signal

/** One browser's storage for a site that keeps its sign-in in cookies, as the real ones do. */
class FakeRealm implements SiteRealm {
  jar: Cookies = new Map()
  account: FakeAccount | undefined
  /** Seconds that a new token lasts. */
  lasts = 300
  /** How far the product's clock is ahead of this computer's. */
  ahead = 0
  asked = 0
  /** Runs while the site works on an answer. */
  meanwhile: (() => void) | undefined
  broken = false
  /** Holds the site's answers back. */
  held: Promise<unknown> | undefined
  #issued = 0
  #listener: () => void = () => undefined

  signIn(account: FakeAccount | undefined): void {
    this.account = account
    this.jar = new Map([["site.csrf", "1"], ...account ? [["site.session", `${account.id}.${this.#issued += 1}`] as const] : []])
    this.#listener()
  }

  cookies = () => Promise.resolve(this.jar)

  async ask(): Promise<SessionAnswer> {
    this.asked += 1
    const [sent, account] = [this.jar, this.account]
    await this.held
    if (this.broken) throw new TypeError("offline")
    this.meanwhile?.()
    const at = Date.now() + this.ahead
    const accessToken = account && tokenOf(account, this.lasts, at)
    if (this.jar !== sent) return { cookies: undefined, accessToken, at }
    this.jar = new Map([...sent, ...account ? [["site.session", `${account.id}.${this.#issued += 1}`] as const] : []])
    return { cookies: this.jar, accessToken, at }
  }

  /** Accounts that the site keeps beside the one it works as. */
  parked: FakeAccount[] = []
  borrowed = 0
  /** How many are being borrowed at this moment, and the most there ever were. */
  readonly borrowing = { now: 0, most: 0 }

  async borrow(id: string): Promise<Loan | undefined> {
    this.borrowed += 1
    this.borrowing.most = Math.max(this.borrowing.most, this.borrowing.now += 1)
    await Promise.resolve()
    this.borrowing.now -= 1
    if (this.broken) throw new TypeError("offline")
    const account = this.parked.find(candidate => candidate.id === id)
    return account && { accessToken: tokenOf(account, this.lasts, Date.now()), at: Date.now(), isKept: () => Promise.resolve(this.parked.includes(account)) }
  }

  onCookies(listener: () => void): void {
    this.#listener = listener
  }

  keep = vi.fn(() => Promise.resolve())
}

let realm: FakeRealm
let access: SiteAccess
const failed = vi.fn()
/** Lets the time pass that Workbench waits before it asks again. */
async function later<T>(waiting: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(5000)
  return waiting
}
const name = async () => (await access.pass(signal))?.account.name

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-20T12:00:00Z") })
  failed.mockReset()
  realm = new FakeRealm()
  access = new SiteAccess({ realm, ready: Promise.resolve(), failed })
  access.open()
})
afterEach(() => vi.useRealTimers())

test("a site without a sign-in isn't asked, and one whose tab was never used isn't even looked at", async () => {
  expect(await access.pass(signal)).toBeUndefined()
  expect(realm.asked).toBe(0)
  const cookies = vi.spyOn(realm, "cookies")
  access = new SiteAccess({ realm, ready: Promise.resolve(), failed })
  realm.signIn(MEMBER)
  expect(await access.pass(signal)).toBeUndefined()
  expect(cookies).not.toHaveBeenCalled()
  access.open()
  expect(await name()).toBe(MEMBER.name)
})

test("one answer serves many requests, until its token is about to end", async () => {
  realm.signIn(MEMBER)
  const first = await access.pass(signal)
  expect(first?.account).toEqual(MEMBER)
  vi.advanceTimersByTime(260_000)
  expect(await access.pass(signal)).toBe(first)
  expect(realm.asked).toBe(1)
  // Also after a night in which the computer slept and no timer ran.
  vi.setSystemTime(new Date("2026-12-21T07:00:00Z"))
  const second = await access.pass(signal)
  expect(second?.accessToken).not.toBe(first?.accessToken)
  expect(realm.asked).toBe(2)
})

test("a computer whose clock is wrong renews in time all the same", async () => {
  for (const ahead of [-3_600_000, 3_600_000]) {
    realm.ahead = ahead
    realm.signIn(MEMBER)
    const asked = realm.asked
    await access.pass(signal)
    vi.advanceTimersByTime(200_000)
    await access.pass(signal)
    expect(realm.asked).toBe(asked + 1)
    vi.advanceTimersByTime(75_000)
    await access.pass(signal)
    expect(realm.asked).toBe(asked + 2)
  }
})

test("the next request after a switch acts as the new account, and after signing out as nobody", async () => {
  realm.signIn(MEMBER)
  expect(await name()).toBe(MEMBER.name)
  realm.signIn(OTHER_MEMBER)
  expect(await name()).toBe(OTHER_MEMBER.name)
  realm.signIn(undefined)
  expect(await access.pass(signal)).toBeUndefined()
  realm.signIn(MEMBER)
  expect(await name()).toBe(MEMBER.name)
})

test("an answer that a switch or a sign-out overtook is never used, and changes nothing in the browser", async () => {
  realm.signIn(MEMBER)
  realm.meanwhile = () => {
    realm.meanwhile = undefined
    realm.signIn(OTHER_MEMBER)
  }
  expect(await later(name())).toBe(OTHER_MEMBER.name)
  realm.signIn(MEMBER)
  realm.meanwhile = () => {
    realm.meanwhile = undefined
    realm.signIn(undefined)
  }
  expect(await later(access.pass(signal))).toBeUndefined()
  expect([...realm.jar.keys()]).toEqual(["site.csrf"])
})

test("a page that asks for its session many times while it loads only delays the answer", async () => {
  realm.signIn(MEMBER)
  let polls = 0
  realm.meanwhile = () => {
    polls += 1
    if (polls <= 12) realm.signIn(MEMBER)
  }
  expect((await later(access.pass(signal)))?.account).toEqual(MEMBER)
  expect(realm.asked).toBe(13)
})

test("a sign-in that never comes to rest is told instead of asked for without end", async () => {
  realm.signIn(MEMBER)
  realm.meanwhile = () => realm.signIn(MEMBER)
  const told = expect(access.pass(signal)).rejects.toThrow(SignInUnread)
  await vi.advanceTimersByTimeAsync(16_000)
  await told
})

test("several requests at once ask the site once", async () => {
  realm.signIn(MEMBER)
  await Promise.all([name(), name(), name()])
  expect(realm.asked).toBe(1)
})

test("a site out of reach, or one that couldn't renew, is a failure and not a sign-out", async () => {
  realm.signIn(MEMBER)
  const watcher = vi.fn()
  await name()
  access.watch(watcher)
  vi.advanceTimersByTime(280_000)
  realm.broken = true
  await expect(access.pass(signal)).rejects.toThrow(SignInUnread)
  realm.broken = false
  realm.lasts = -5
  await expect(access.pass(signal)).rejects.toThrow(SignInUnread)
  expect(access.account).toEqual(MEMBER)
  expect(watcher).not.toHaveBeenCalled()
  realm.lasts = 300
  expect(await name()).toBe(MEMBER.name)
})

test("a token that the product refused isn't used again", async () => {
  realm.signIn(MEMBER)
  const pass = await access.pass(signal)
  access.refused("another token")
  expect(await access.pass(signal)).toBe(pass)
  access.refused(pass?.accessToken ?? "")
  expect(await access.pass(signal)).not.toBe(pass)
  expect(realm.asked).toBe(2)
})

test("a routine's account goes on while the site works as another one, until the member signs it out", async () => {
  realm.signIn(MEMBER)
  expect((await access.pass(signal, MEMBER.id))?.account).toEqual(MEMBER)
  expect(realm.borrowed).toBe(0)
  realm.parked = [MEMBER]
  realm.signIn(OTHER_MEMBER)
  const [first, same] = await Promise.all([access.pass(signal, MEMBER.id), access.pass(signal, MEMBER.id)])
  expect(first?.account).toEqual(MEMBER)
  expect(same).toBe(first)
  expect([realm.borrowed, realm.borrowing.most]).toEqual([1, 1])
  // Everybody else is still served as the account on the tab.
  expect([await name(), access.account?.name]).toEqual([OTHER_MEMBER.name, OTHER_MEMBER.name])

  vi.advanceTimersByTime(275_000)
  const renewed = await access.pass(signal, MEMBER.id)
  expect(renewed?.accessToken).not.toBe(first?.accessToken)
  access.refused(renewed?.accessToken ?? "")
  await access.pass(signal, MEMBER.id)
  expect(realm.borrowed).toBe(3)

  vi.advanceTimersByTime(275_000)
  await name()
  realm.broken = true
  await expect(access.pass(signal, MEMBER.id)).rejects.toThrow(SignInUnread)
  realm.broken = false
  expect((await access.pass(signal, MEMBER.id))?.account).toEqual(MEMBER)
  realm.parked = []
  expect((await access.pass(signal, MEMBER.id))?.account).toEqual(OTHER_MEMBER)
})

test("whoever watches hears of a switch on the site by itself, once, and not of a renewal", async () => {
  realm.signIn(MEMBER)
  await name()
  const watcher = vi.fn()
  const stop = access.watch(watcher)
  realm.signIn(MEMBER)
  await vi.advanceTimersByTimeAsync(1000)
  expect(watcher).not.toHaveBeenCalled()
  realm.signIn(OTHER_MEMBER)
  await vi.advanceTimersByTimeAsync(1000)
  expect(watcher.mock.calls).toEqual([[OTHER_MEMBER]])
  realm.signIn(undefined)
  await vi.advanceTimersByTimeAsync(1000)
  expect(watcher.mock.calls).toEqual([[OTHER_MEMBER], [undefined]])
  stop()
  realm.signIn(MEMBER)
  await vi.advanceTimersByTimeAsync(1000)
  expect(watcher).toHaveBeenCalledTimes(2)
  expect(failed).not.toHaveBeenCalled()
})

test("nothing leaves before Workbench is proven, and waiting can be given up", async () => {
  const ready = Promise.withResolvers<undefined>()
  access = new SiteAccess({ realm, ready: ready.promise, failed })
  access.open()
  realm.signIn(MEMBER)
  const leaving = new AbortController()
  const waiting = access.pass(leaving.signal)
  leaving.abort(new Error("left"))
  await expect(waiting).rejects.toThrow("left")
  expect(realm.asked).toBe(0)
  ready.resolve(undefined)
  expect(await name()).toBe(MEMBER.name)
})

test("the cookies of a site that is in use reach the disk before the program ends, and another site isn't touched", async () => {
  await access.keep()
  expect(realm.keep).toHaveBeenCalledOnce()
  const unused = new FakeRealm()
  await new SiteAccess({ realm: unused, ready: Promise.resolve(), failed }).keep()
  expect(unused.keep).not.toHaveBeenCalled()
})

test("leaving waits for a renewal that is on its way, and asks the site no more", async () => {
  realm.signIn(MEMBER)
  const answered = Promise.withResolvers<undefined>()
  realm.held = answered.promise
  const waiting = expect(access.pass(AbortSignal.timeout(1000))).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(1000)
  await waiting
  const before = realm.jar
  let kept: Cookies | undefined
  realm.keep.mockImplementation(() => {
    kept = realm.jar
    return Promise.resolve()
  })
  const leaving = access.keep()
  await vi.advanceTimersByTimeAsync(100)
  expect(kept).toBeUndefined()
  answered.resolve(undefined)
  await leaving
  expect(kept).toBe(realm.jar)
  expect(kept).not.toBe(before)
  realm.signIn(OTHER_MEMBER)
  await vi.advanceTimersByTimeAsync(1000)
  expect(realm.asked).toBe(1)
})

test("leaving doesn't wait for a question that Workbench never sent, because this version isn't proven", async () => {
  access = new SiteAccess({ realm, ready: new Promise(() => undefined), failed })
  access.open()
  realm.signIn(MEMBER)
  void access.pass(signal)
  await access.keep()
  expect(realm.keep).toHaveBeenCalledOnce()
})
