import type { ProductDescriptor } from "./descriptor.ts"

/** A record as its product addresses it. */
export interface RecordAddress {
  /** The id in the record's address. The product puts the same one on the record in its pages, as `data-entity`. */
  readonly entity: string
  /** The record's own page, with nothing in it that the product didn't define. */
  readonly webUrl: string
  /** Where the product answers for this one record. */
  readonly service: string | ChosenService
  /** What the member reads when this kind of record isn't there, for a product that has several. */
  readonly missing?: string
  /** Set for what a list only names, such as a project of the video editor and everything in its video. */
  readonly isSeenOnItsPageOnly?: true
}

/** An address that names everything the product needs to find the record. */
export interface FullAddress {
  readonly webUrl: string
  readonly service: string
}

/** An address that doesn't name its project. The site then looks in the one that the member chose there last. */
export interface ChosenService {
  /** Where the product answers which project that is. */
  readonly choice: string
  /** Nothing comes back when the member chose none. */
  readonly within: (choice: unknown) => FullAddress | undefined
}

/** What a product confirmed after a change. */
export interface SavedRecord {
  readonly webUrl: string
  readonly title: string
  /** What members call the record, when the product names it and its address doesn't hold it. */
  readonly code?: string
  readonly verb: string
  /** Names of what was sent, in the member's words. */
  readonly fields: readonly string[]
  /** Set where the product's page shows the change by itself. It stands in the console, and its page opens only by a press on it. */
  readonly isQuiet?: true
}

export interface Change {
  readonly tool: string
  readonly request: Readonly<Record<string, unknown>>
  readonly answer: unknown
}

/** How Workbench finds one record of a product. It relies on the record's address and its `data-entity` alone. */
export interface RecordFocus {
  /** Nothing comes back for an address that isn't the own page of a record with a `data-entity`. */
  readonly recordAt: (url: URL) => RecordAddress | undefined
  /** The status of the product's answer for a record that isn't there. */
  readonly missingStatus: number
  /** Reads the title out of the product's answer for one record. */
  readonly titleOf: (answer: unknown) => string | undefined
  /** Reads what members call the record out of the same answer, for a product whose address holds only an id. */
  readonly codeOf?: (answer: unknown) => string | undefined
  /** What the member reads about a record that isn't there. */
  readonly missing: string
  /** Set when members call a record by the id in its address, as a Fuseki item by its code. */
  readonly readable?: true
  /** Reads what an agent changed from the product's own answer. Nothing comes back for an answer it can't read. */
  readonly saved?: (change: Change) => SavedRecord | undefined
}

export interface ProductRecord extends RecordAddress {
  readonly product: ProductDescriptor
}

/** The product and record of an address. Every part of the address is compared, and only the known ones are kept. */
export function recordPage(products: readonly ProductDescriptor[], webUrl: string): ProductRecord | undefined {
  if (!URL.canParse(webUrl)) return undefined
  const url = new URL(webUrl)
  const product = products.find(({ origin }) => origin === url.origin)
  if (!product || url.username || url.password) return undefined
  const record = product.focus.recordAt(url)
  return record && { ...record, product }
}

/** Whether a page that outlines a record can stay when the record is asked for again. Its row in a list is enough, unless the record is only seen on its own page. */
export function canStayAt({ focus }: ProductDescriptor, page: URL, asked: URL): boolean {
  const record = focus.recordAt(asked)
  return record?.isSeenOnItsPageOnly !== true || focus.recordAt(page)?.entity === record.entity
}

/** Names the fields that a request filled in. Ids and versions have no name here, so they are left out. */
export function namedFields(request: Readonly<Record<string, unknown>>, names: Readonly<Record<string, string>>): string[] {
  return Object.entries(names).filter(([field]) => request[field] != null).map(([, name]) => name)
}
