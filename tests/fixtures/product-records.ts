import { randomUUID } from "node:crypto"

/** A record with a page of its own. An agent can ask to delete an entry of Mentat or a work item of Fuseki. */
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
  readonly projectId?: string
  readonly projectKey?: string
  readonly entryId?: string
  readonly entityId?: string
  readonly referenceCode?: string
  readonly canvasVersion?: number
  readonly runId?: string
  readonly changeSetId?: string
  readonly summary?: string
  readonly outcome?: string
}

/** A run of Mentat or a change set of Fuseki. */
interface Key {
  readonly id: string
  readonly summary?: string
  outcome?: string
  readonly deleted: string[]
}

type Answer = { readonly value: unknown, readonly isError: boolean }
const said = (value: unknown): Answer => ({ value, isError: false })
const refused = (refusal: Refusal): Answer => ({ value: { recovery: "", fields: [], ...refusal }, isError: true })

/** Every record of one fake product, and the tools that read and delete them. */
export class ProductRecords {
  readonly #mentat: boolean
  readonly all: FakeRecord[] = []
  /** Every run or change set that was opened, in order. */
  readonly keys: Key[] = []
  /** What the product answers in place of a delete. */
  refusal: Refusal | undefined
  /** Runs right before the tool of this name answers, like somebody else who is faster. */
  before: { readonly tool: string, readonly act: () => void } | undefined

  constructor(mentat: boolean) {
    this.#mentat = mentat
  }

  /** Counts up with every record, also when some were deleted. */
  get next(): number {
    return this.all.length + this.keys.flatMap(({ deleted }) => deleted).length + 1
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
    if (this.before?.tool === tool) {
      const { act } = this.before
      this.before = undefined
      act()
    }
    return this.#mentat ? this.#useMentat(tool, request) : this.#useFuseki(tool, request)
  }

  #useMentat(tool: string, { entryId, entityId, canvasVersion, runId, outcome }: Request): Answer | undefined {
    const entry = this.#find(entryId)
    switch (tool) {
      case "get_entry":
        if (!entry) return refused({ code: "NOT_FOUND", message: "There is no such entry" })
        return said({ id: entry.id, title: entry.title, body: "Body", referenceCode: entry.code, updatedAtUtc: entry.changedAtUtc, canvasVersion: entry.revision })
      case "start_run": return said({ run: { run: { id: this.#open().id, status: "Running" }, webUrl: "" }, package: null })
      case "delete_entry": {
        if (this.refusal) return refused(this.refusal)
        if (!entry) return refused({ code: "NOT_FOUND", message: "There is no such entry" })
        if (entry.revision !== canvasVersion) return refused({ code: "CONFLICT", message: "The canvas moved", fields: [{ name: "canvasVersion", problem: `It is ${entry.revision} now` }] })
        return this.#remove(entry, runId) ?? said({ canvasVersion: entry.revision + 1 })
      }
      case "end_run": return this.#end(runId, outcome) ?? said({ run: { run: { id: runId } }, written: [] })
      case "get_history": return entityId === undefined ? undefined : said({
        items: this.keys.filter(({ deleted }) => deleted.includes(entityId)).map(({ id }) => ({ kind: "Deleted", runId: id })), pageSize: 25, nextCursor: null,
      })
      default: return undefined
    }
  }

  #useFuseki(tool: string, { referenceCode, changeSetId, summary, outcome }: Request): Answer | undefined {
    const item = this.#find(referenceCode)
    const document = (record: FakeRecord, deletedAtUtc: string | null) =>
      ({ title: record.title, referenceCode: record.code, updatedAtUtc: record.changedAtUtc, deletedAtUtc })
    switch (tool) {
      // Another test asks for items that aren't here.
      case "get_work_item": return item && said({ workItem: document(item, null), version: item.revision, labels: [], customFieldValues: [], parentReferenceCode: null })
      case "start_change_set": return said({ changeSetId: (this.keys.find(key => key.summary === summary) ?? this.#open(summary)).id, status: "Running" })
      case "delete_work_item": {
        if (this.refusal) return refused(this.refusal)
        if (!item) return refused({ code: "NOT_FOUND", message: "There is no such work item" })
        return this.#remove(item, changeSetId) ?? said({ body: document(item, "2026-12-19T12:00:00+00:00"), version: item.revision + 1 })
      }
      case "complete_change_set": return this.#end(changeSetId, outcome) ?? said({ changeSetId, status: outcome })
      case "get_change_set": return said({
        changeSet: { changeSetId }, events: [], written: { createdReferenceCodes: [], changedReferenceCodes: this.keys.find(({ id }) => id === changeSetId)?.deleted ?? [], revertedReferenceCodes: [] },
      })
      default: return undefined
    }
  }

  #find(id: string | undefined): FakeRecord | undefined {
    return id === undefined ? undefined : this.get(id)
  }

  #open(summary?: string): Key {
    const key = { id: randomUUID(), ...(summary !== undefined && { summary }), deleted: [] }
    this.keys.push(key)
    return key
  }

  #remove(record: FakeRecord, keyId: string | undefined): Answer | undefined {
    const key = this.keys.find(({ id }) => id === keyId)
    if (!key || key.outcome !== undefined) return refused({ code: "CONFLICT", message: "That run is no longer running" })
    this.all.splice(this.all.indexOf(record), 1)
    key.deleted.push(record.id)
    return undefined
  }

  #end(keyId: string | undefined, outcome: string | undefined): Answer | undefined {
    const key = this.keys.find(({ id }) => id === keyId)
    if (!key || key.outcome !== undefined) return refused({ code: "CONFLICT", message: "That run is no longer running" })
    key.outcome = outcome ?? "Completed"
    return undefined
  }
}
