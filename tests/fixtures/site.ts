import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { vi } from "vitest"

import { CatalogueStore } from "../../apps/desktop/src/infrastructure/access/catalogue-store.ts"
import { ProductLine } from "../../apps/desktop/src/infrastructure/access/product-line.ts"
import { RunnerLine } from "../../apps/desktop/src/infrastructure/access/runner-line.ts"
import { SiteAccess, type SiteRealm } from "../../apps/desktop/src/infrastructure/access/site-access.ts"
import { ProductRealm, tokenOf, type FakeAccount } from "./product-realm.ts"

/** Workbench's line to one fake product, with the sign-in of the product's site behind it. */
export class TestSite {
  readonly product: ProductRealm
  readonly line: ProductLine
  /** Workbench's line to the product's routines. */
  readonly runner: RunnerLine
  readonly access: SiteAccess
  readonly failed = vi.fn()
  online = true
  /** Accounts that the site keeps signed in beside the one it works as. */
  parked: readonly FakeAccount[] = []
  /** Runs as soon as a request reached the product, before its answer is on the way back. */
  meanwhile: (() => unknown) | undefined
  readonly #folder: string
  #changed: () => void = () => undefined

  private constructor(id: string, folder: string) {
    this.#folder = folder
    this.product = new ProductRealm(id)
    this.product.member = "member"
    const realm: SiteRealm = {
      cookies: () => Promise.resolve(new Map(this.product.cookie ? [["session", this.product.cookie]] : [])),
      ask: async () => {
        const answer = await this.#fetch(this.product.product.session)
        return { cookies: await realm.cookies(), accessToken: (await answer.json() as { accessToken?: string } | null)?.accessToken, at: Date.now() }
      },
      borrow: id => {
        const account = this.parked.find(candidate => candidate.id === id)
        return Promise.resolve(account && { accessToken: tokenOf(account), at: Date.now(), isKept: () => Promise.resolve(this.parked.includes(account)) })
      },
      onCookies: listener => { this.#changed = listener },
      keep: () => Promise.resolve(),
    }
    this.access = new SiteAccess({ realm, ready: Promise.resolve(), failed: this.failed })
    this.access.open()
    this.line = this.#open()
    const { access, failed, product: { product } } = this
    const [runner] = product.runners
    if (!runner) throw new Error(`${id} has no routines`)
    this.runner = new RunnerLine({
      product, runner, access, failed,
      ask: ({ accessToken }, address, signal, change) => this.#fetch(address, {
        method: change?.method ?? "GET", signal, headers: { authorization: `Bearer ${accessToken}` }, ...(change?.body !== undefined && { body: JSON.stringify(change.body) }),
      }),
    })
  }

  static async create(id: string): Promise<TestSite> {
    return new TestSite(id, await mkdtemp(join(tmpdir(), "workbench-site-")))
  }

  /** The line as the next start of Workbench has it. */
  restarted(): ProductLine {
    return this.#open()
  }

  /** The member signs in to this account on the site, or out. */
  signIn(account: FakeAccount | undefined): void {
    this.product.member = account ? "member" : "signedOut"
    if (account) this.product.account = account
    this.#changed()
  }

  /** Everything that Workbench keeps about the product on the disk. */
  async files(): Promise<string> {
    return (await Promise.all((await readdir(this.#folder)).map(name => readFile(join(this.#folder, name), "utf8")))).join("\n")
  }

  dispose(): Promise<void> {
    return rm(this.#folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }

  #open(): ProductLine {
    const { access, failed, product: { product } } = this
    return new ProductLine({ product, access, failed, version: "1", store: new CatalogueStore(this.#folder), fetch: this.#fetch, fetchList: this.#fetch })
  }

  readonly #fetch: ProductRealm["fetch"] = async (url, init) => {
    if (!this.online) throw new TypeError("offline")
    const answer = await this.product.fetch(url, init)
    if (String(url) === this.product.product.toolServer) await this.meanwhile?.()
    return answer
  }
}
