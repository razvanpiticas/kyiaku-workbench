import { recordPage, type ChosenService, type FullAddress, type ProductDescriptor, type ProductRecord } from "@workbench/products"

import type { RecordPage, Records, RecordStanding } from "../../application/reveal-change.ts"
import { askAsMember } from "./site-session.ts"

const FORBIDDEN = 403

/** Finds records by their address, and asks the product about one as the member who is signed in to its site. */
export class ProductRecords implements Records {
  readonly #products: readonly ProductDescriptor[]

  constructor(products: readonly ProductDescriptor[]) {
    this.#products = products
  }

  find(webUrl: string): RecordPage | undefined {
    const record = this.#record(webUrl)
    if (!record) return undefined
    const { product: { id, label, focus }, entity } = record
    return { product: id, label, entity, webUrl: record.webUrl, missing: focus.missing }
  }

  async read({ webUrl }: RecordPage, signal: AbortSignal): Promise<RecordStanding> {
    const named = this.#record(webUrl)
    if (!named) throw new Error("No product has this address")
    const { product } = named
    const ask = async (address: string) => {
      const answer = await askAsMember(product, address, signal)
      if (!answer) throw new Error(`Nobody is signed in to ${product.id}`)
      return answer.response
    }
    const { service, webUrl: address } = typeof named.service === "string" ? { ...named, service: named.service } : await chosen(named.service, ask)
    const answer = await ask(service)
    if (answer.status === FORBIDDEN) return { found: false, denied: true }
    if (answer.status === product.focus.missingStatus) return { found: false, denied: false }
    if (!answer.ok) throw new Error(`${product.id} answered ${answer.status} about a record`)
    const title = product.focus.titleOf(await answer.json())
    return { found: true, webUrl: address, ...(title !== undefined && { title }) }
  }

  #record(webUrl: string): ProductRecord | undefined {
    return recordPage(this.#products, webUrl)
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
