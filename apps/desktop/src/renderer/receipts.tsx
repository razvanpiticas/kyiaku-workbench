import { REVEAL, type LatestOpening, type Receipt } from "@workbench/contracts"
import { Check } from "lucide-react"
import { useEffect, useRef, type RefObject } from "react"

import { keepInView } from "./keep-in-view.ts"

/** Where the member left the list of each tab, and which opening it showed then. */
const left = new Map<string, { readonly top: number, readonly opening: number | undefined }>()

interface ReceiptsProps {
  /** The tab of the console. */
  readonly session: string
  readonly receipts: readonly Receipt[]
  readonly latest: LatestOpening | undefined
  /** The receipt whose record is outlined. Its title is where the line starts. */
  readonly traced: string | undefined
  readonly source: RefObject<HTMLSpanElement | null>
}

/** What the session's agent saved, as the products confirmed it. Nothing here comes from the terminal. */
export function Receipts({ session, receipts, latest, traced, source }: ReceiptsProps) {
  const list = useRef<HTMLOListElement>(null)
  const shown = receipts.find(({ operationId }) => operationId === latest?.operationId) ?? receipts.at(-1)
  // Each opening brings its result into view once. What happens to the result afterwards doesn't.
  useEffect(() => {
    const item = list.current?.querySelector<HTMLElement>(`[data-operation="${shown?.operationId}"]`)
    const title = item?.querySelector<HTMLElement>("button span")
    // A record that can't be seen in place has its explanation below the title, and no line that starts there.
    const before = left.get(session)
    const top = before?.opening === latest?.opening ? before?.top : undefined
    return list.current && item && title ? keepInView(list.current, item, () => item.querySelector<HTMLElement>(".reason") ?? title, top) : undefined
  }, [session, shown?.operationId, latest?.opening])
  return <ol className="receipts" ref={list} aria-label="Changes" aria-live="polite" tabIndex={0}
    onScroll={({ currentTarget }) => left.set(session, { top: currentTarget.scrollTop, opening: latest?.opening })}>
    {receipts.map(({ operationId, label, project, title, saved, reveal, note }) => <li key={operationId} data-operation={operationId}>
      <p className="operation">{saved?.verb ?? "Opened"} <strong>{label}{project !== undefined && ` / ${project}`}</strong></p>
      {saved && saved.fields.length > 0 && <small>{sentence(saved.fields)}</small>}
      <div className={saved ? "result saved" : "result"}>
        {saved && <p><Check />Saved in {label}.</p>}
        <button type="button" title={`Show this record in ${label}`} onClick={() => void window.workbench.show(operationId)}>
          <span ref={operationId === traced ? source : undefined}>{title}</span>
        </button>
      </div>
      {reveal === REVEAL.opening && <p className="note">Opening…</p>}
      {note !== undefined && <p className="note"><span className="reason">{note}</span></p>}
    </li>)}
  </ol>
}

/** Title, description and priority */
function sentence(names: readonly string[]): string {
  const text = [names.slice(0, -1).join(", "), ...names.slice(-1)].filter(Boolean).join(" and ")
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`
}
