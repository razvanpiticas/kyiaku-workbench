import { useRef, useState } from "react"

import { fileSize } from "./file-size.ts"
import { Review } from "./review.tsx"

/** Just the additional models for cutting people out of a clip or photograph. */
export function PersonToolsRow({ bytes }: { bytes: number }) {
  const remove = useRef<HTMLButtonElement>(null)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const close = () => {
    setAsking(false)
    remove.current?.focus()
  }
  const answer = async () => {
    setAsking(false)
    setRefusal(undefined)
    setBusy(true)
    const result = await window.workbench.removePersonTools().finally(() => setBusy(false))
    if (!result.ok) setRefusal(result.error.reason)
  }
  return <li className="row" data-tool="person-tools" data-status="ready">
    <strong>Cut a person out</strong>
    <span className="detail">{fileSize(bytes)}</span>
    <span className="state">Installed</span>
    <span className="action">
      <button type="button" className="outlined" ref={remove} disabled={busy} onClick={() => setAsking(true)}>{busy ? "Removing…" : "Remove"}</button>
    </span>
    {refusal && <p className="failure" role="alert">{refusal}</p>}
    {asking && <Review id="remove-person-tools" question="Remove the tools for cutting people out?" close={close}>
      <p>It frees {fileSize(bytes)}. Your clips, photographs and everyone you cut out stay. You can download the tools again in Benevox.</p>
      <div className="choices">
        <button type="button" className="outlined" onClick={close}>Cancel</button>
        <button type="button" className="primary" onClick={() => void answer()}>Remove</button>
      </div>
    </Review>}
  </li>
}
