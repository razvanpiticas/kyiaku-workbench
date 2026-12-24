import { recordPage, type ChosenService, type FullAddress, type ProductRecord } from "@workbench/products"

import type { RecordPage, Records, RecordStanding } from "../../application/reveal-change.ts"
import type { SignedInSite } from "./realm-memberships.ts"
import { askAs } from "./site-session.ts"

const FORBIDDEN = 403

/** Finds records by their address, and asks the product about one as the member who is signed in to its site. */
export class ProductRecords implements Records {
  readonly #sites: readonly SignedInSite[]

  constructor(sites: readonly SignedInSite[]) {
    this.#sites = sites
  }

  find(webUrl: string): RecordPage | undefined {
    const record = this.#record(webUrl)
    if (!record) return undefined
    const { product: { id, label, focus }, entity } = record
    return {
      product: id, label, entity, webUrl: record.webUrl, missing: record.missing ?? focus.missing, isFull: typeof record.service === "string", ...(focus.readable && { code: entity }),
    }
  }

  async read({ webUrl }: RecordPage, signal: AbortSignal): Promise<RecordStanding> {
    const named = this.#record(webUrl)
    if (!named) throw new Error("No product has this address")
    const { product } = named
    const pass = await this.#sites.find(site => site.product === product)?.access.pass(signal)
    if (!pass) throw new Error(`Nobody is signed in to ${product.id}`)
    const ask = (address: string) => askAs(pass, product, address, signal)
    const { service, webUrl: address } = typeof named.service === "string" ? { ...named, service: named.service } : await chosen(named.service, ask)
    const answer = await ask(service)
    if (answer.status === FORBIDDEN) return { found: false, denied: true }
    if (answer.status === product.focus.missingStatus) return { found: false, denied: false }
    if (!answer.ok) throw new Error(`${product.id} answered ${answer.status} about a record`)
    const body: unknown = await answer.json()
    const title = product.focus.titleOf(body)
    const code = product.focus.codeOf?.(body)
    return { found: true, webUrl: address, ...(title !== undefined && { title }), ...(code !== undefined && { code }) }
  }

  #record(webUrl: string): ProductRecord | undefined {
    return recordPage(this.#sites.map(({ product }) => product), webUrl)
  }
}

/** The record in the project that the member chose last. */
async function chosen({ choice, within }: ChosenService, ask: (address: string) => Promise<Response>): Promise<FullAddress> {
  const answer = await ask(choice)
  if (!answer.ok) throw new Error(`The product answered ${answer.status} about the chosen project`)
  const full = within(await answer.json())
  if (!full) throw new Error("The member chose no project to look in")
  return full
}
