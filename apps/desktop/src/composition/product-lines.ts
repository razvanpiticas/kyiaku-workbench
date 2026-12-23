import { PRODUCTS, type Fetch } from "@workbench/products"
import { app } from "electron"

import { CatalogueStore } from "../infrastructure/access/catalogue-store.ts"
import { ProductLine } from "../infrastructure/access/product-line.ts"
import { RunnerLine } from "../infrastructure/access/runner-line.ts"
import { SiteAccess } from "../infrastructure/access/site-access.ts"
import { ownSession } from "../infrastructure/own-session.ts"
import { safeCause } from "../infrastructure/safe-cause.ts"
import type { SignedInSite } from "../infrastructure/views/realm-memberships.ts"
import { askAs, ElectronRealm } from "../infrastructure/views/site-session.ts"

/** Requests to the tool servers carry nothing of a site's storage but the token of the moment. */
const TOOLS_PARTITION = "product-tools"
/** A product sends the answers on one connection one after the other, and its list of tools is long. Another session has another connection. */
const LISTS_PARTITION = "product-lists"
/** The sites end a sign-in made here that nobody used for 30 days. An open page of theirs uses it all the time, a tab without one doesn't. */
const RENEWAL_MS = 30 * 60_000

export interface ProductSite extends SignedInSite {
  readonly line: ProductLine
  /** The product's services that have routines. */
  readonly runners: readonly RunnerLine[]
}

/**
 * Who is signed in to each product's site, and the lines to its tools and its routines as that account. No request leaves before `proven`,
 * because a version on trial can be stopped at any moment.
 */
export function createProductSites(folder: string, proven: Promise<unknown>): readonly ProductSite[] {
  const store = new CatalogueStore(folder)
  const fetchIn = (partition: string): Fetch => {
    const network = ownSession(partition)
    return (url, init) => network.fetch(String(url), { ...init, credentials: "omit", cache: "no-store" })
  }
  const [fetch, fetchList] = [fetchIn(TOOLS_PARTITION), fetchIn(LISTS_PARTITION)]
  const sites = PRODUCTS.map(product => {
    const access = new SiteAccess({
      realm: new ElectronRealm(product), ready: proven,
      failed: error => console.error(`reading the ${product.id} sign-in failed: ${safeCause(error)}`),
    })
    const line = new ProductLine({
      product, access, store, fetch, fetchList, version: app.getVersion(),
      failed: (name, error) => console.error(`using ${name} for an agent failed: ${safeCause(error)}`),
    })
    const runners = product.runners.map(runner => new RunnerLine({
      product, runner, access,
      ask: (pass, address, signal, change) => askAs(pass, product, address, signal, change),
      failed: (source, error) => console.error(`asking ${source} about its routines failed: ${safeCause(error)}`),
    }))
    return { product, access, line, runners }
  })
  setInterval(() => {
    for (const { access } of sites) if (access.account) void access.renew()
  }, RENEWAL_MS)
  return sites
}
