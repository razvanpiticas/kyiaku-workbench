/** A record with a page of its own. An agent can delete an entry of Mentat or a work item of Fuseki. */
export interface FakeRecord {
  /** The one in its address: an entry's or video's own id, or the code of a work item. */
  readonly id: string
  /** The only project that has it. Every project does otherwise. */
  readonly project?: string
  readonly code: string
  title: string
  revision: number
  readonly changedAtUtc: string
  /** The product refuses it, or has lost it since its address was given out. */
  readonly gone?: "missing" | "forbidden"
  /** Body of its page once it was drawn. Otherwise one element carries the record's id. */
  readonly draws?: string | undefined
}

/** The product's own words when it doesn't do what a tool asked. */
interface Refusal {
  readonly code: string
  readonly message: string
  readonly fields?: readonly { readonly name: string, readonly problem: string }[]
}

interface Request {
  readonly entryId?: string
  readonly referenceCode?: string
  readonly canvasVersion?: number
}

type Answer = { readonly value: unknown, readonly isError: boolean }
const said = (value: unknown): Answer => ({ value, isError: false })
const refused = (refusal: Refusal): Answer => ({ value: { recovery: "", fields: [], ...refusal }, isError: true })

/** Every record of one fake product, and the tools that read and delete them. */
export class ProductRecords {
  readonly #mentat: boolean
  readonly all: FakeRecord[] = []
  #deleted = 0

  constructor(mentat: boolean) {
    this.#mentat = mentat
  }

  /** Counts up with every record, also when some were deleted. */
  get next(): number {
    return this.all.length + this.#deleted + 1
  }

  get(id: string): FakeRecord | undefined {
    return this.all.find(record => record.id === id)
  }

  /** Adds a record, or changes the one with this id. */
  set(id: string, details: { readonly title: string } & Partial<Omit<FakeRecord, "id">>): void {
    const known = this.get(id)
    if (known) Object.assign(known, { revision: known.revision + 1 }, details)
    else this.all.push({ id, code: this.#mentat ? `CS-${this.next}` : id, revision: 1, changedAtUtc: "2026-12-19T10:00:00+00:00", ...details })
  }

  /** Nothing comes back for a tool that is about something else. */
  use(tool: string, request: Request): Answer | undefined {
    return this.#mentat ? this.#useMentat(tool, request) : this.#useFuseki(tool, request)
  }

  #useMentat(tool: string, { entryId = "", canvasVersion }: Request): Answer | undefined {
    const entry = this.get(entryId)
    switch (tool) {
      case "get_entry":
        if (!entry) return refused({ code: "NOT_FOUND", message: "There is no such entry" })
        return said({ id: entry.id, title: entry.title, body: "Body", referenceCode: entry.code, updatedAtUtc: entry.changedAtUtc, canvasVersion: entry.revision })
      case "delete_entry":
        if (!entry) return refused({ code: "NOT_FOUND", message: "There is no such entry" })
        if (entry.revision !== canvasVersion) return refused({ code: "CONFLICT", message: "The canvas moved", fields: [{ name: "canvasVersion", problem: `It is ${entry.revision} now` }] })
        this.#remove(entry)
        return said({ canvasVersion: entry.revision + 1 })
      default: return undefined
    }
  }

  #useFuseki(tool: string, { referenceCode = "" }: Request): Answer | undefined {
    const item = this.get(referenceCode)
    const document = (record: FakeRecord, deletedAtUtc: string | null) =>
      ({ title: record.title, referenceCode: record.code, updatedAtUtc: record.changedAtUtc, deletedAtUtc })
    switch (tool) {
      // Another test asks for items that aren't here.
      case "get_work_item": return item && said({ workItem: document(item, null), version: item.revision, labels: [], customFieldValues: [], parentReferenceCode: null })
      case "delete_work_item":
        if (!item) return refused({ code: "NOT_FOUND", message: "There is no such work item" })
        this.#remove(item)
        return said({ body: document(item, "2026-12-19T12:00:00+00:00"), version: item.revision + 1 })
      default: return undefined
    }
  }

  #remove(record: FakeRecord): void {
    this.all.splice(this.all.indexOf(record), 1)
    this.#deleted += 1
  }
}
