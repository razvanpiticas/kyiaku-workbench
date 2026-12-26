import type { ToolsState } from "@workbench/contracts"
import { useRef, useState } from "react"

import { gigabytes } from "./file-size.ts"

/** What videos were made of, kept for the next export. It is only time saved, so it goes without a question. */
export function FinishedPartsRow({ parts: { bytes, limitBytes } }: { parts: NonNullable<ToolsState["finishedParts"]> }) {
  const row = useRef<HTMLLIElement>(null)
  const [clearing, setClearing] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const clear = async () => {
    setRefusal(undefined)
    setClearing(true)
    const result = await window.workbench.clearFinishedParts().finally(() => setClearing(false))
    if (!result.ok) return setRefusal(result.error.reason)
    // The button goes with the parts, and the keyboard goes on from the row, which says that they are gone.
    row.current?.focus()
  }
  return <li className="row" data-tool="finished-parts" ref={row} tabIndex={-1}>
    <strong>Finished parts of your videos</strong>
    <span className="detail">{gigabytes(bytes)} of at most {gigabytes(limitBytes)}</span>
    {/* The other rows say their state here. */}
    <span />
    <span className="action">
      {bytes > 0 && <button type="button" className="outlined" disabled={clearing} onClick={() => void clear()}>{clearing ? "Clearing…" : "Clear"}</button>}
    </span>
    <p className="needs">They make your next export quick. Your projects and videos don't need them.</p>
    {refusal !== undefined && bytes > 0 && <p className="failure" role="alert">{refusal}</p>}
  </li>
}
