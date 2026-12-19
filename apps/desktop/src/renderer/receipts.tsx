import { REVEAL, type Receipt } from "@workbench/contracts"
import { Check } from "lucide-react"
import { useEffect, useRef, useState, type RefObject } from "react"

import { keepInView } from "./keep-in-view.ts"

interface ReceiptsProps {
  readonly receipts: readonly Receipt[]
  /** The receipt whose record is outlined. Its title is where the line starts. */
  readonly traced: string | undefined
  readonly source: RefObject<HTMLSpanElement | null>
}

/** What the session's agent saved, as the products confirmed it. Nothing here comes from the terminal. */
export function Receipts({ receipts, traced, source }: ReceiptsProps) {
  const list = useRef<HTMLOListElement>(null)
  const opening = receipts.find(({ reveal }) => reveal === REVEAL.opening)?.operationId
  const [last, setLast] = useState({ opening, latest: opening, turn: 0 })
  if (opening !== last.opening) setLast(opening === undefined ? { ...last, opening } : { opening, latest: opening, turn: last.turn + 1 })
  const shown = receipts.find(({ operationId }) => operationId === last.latest) ?? receipts.at(-1)
  // Each opening brings its result into view once. What happens to the result afterwards doesn't.
  useEffect(() => {
    const item = list.current?.querySelector<HTMLElement>(`[data-operation="${shown?.operationId}"]`)
    const title = item?.querySelector<HTMLElement>("button span")
    return list.current && item && title ? keepInView(list.current, item, title) : undefined
  }, [shown?.operationId, last.turn])
  return <ol className="receipts" ref={list} aria-label="Changes" aria-live="polite" tabIndex={0}>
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
      {note !== undefined && <p className="note">{note}</p>}
    </li>)}
  </ol>
}

/** Title, description and priority */
function sentence(names: readonly string[]): string {
  const text = [names.slice(0, -1).join(", "), ...names.slice(-1)].filter(Boolean).join(" and ")
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`
}
