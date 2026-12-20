import type { Approval, Decision as Choice } from "@workbench/contracts"
import { Check, LockKeyhole, TriangleAlert } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { terminalViews } from "./terminal-views.ts"

/**
 * The question appears while the member works, so a click that was meant for the terminal must not approve anything. The
 * outcome takes its place, so the second half of a double click must not put it away unread.
 */
const SETTLE_MS = 700

/** The question about one delete and, in its place, how it ended. The member answers it here and nowhere else. */
export function Decision({ approval }: { approval: Approval }) {
  const { id, state } = approval
  const panel = useRef<HTMLElement>(null)
  const settled = useSettled(state)
  const end = useRef<HTMLElement>(null)
  const seen = useSeen(end)
  const decide = (choice: Choice["choice"]) => {
    if (choice === "close") terminalViews.focus()
    void window.workbench.decide({ id, choice })
  }
  const deciding = state === "waiting" || state === "verifying"
  useEffect(() => {
    // The terminal keeps every other key for its program, so this one leads here.
    const enter = (event: KeyboardEvent) => {
      if (event.key !== "F6") return
      event.preventDefault()
      event.stopPropagation()
      panel.current?.focus()
    }
    document.addEventListener("keydown", enter, { capture: true })
    return () => document.removeEventListener("keydown", enter, { capture: true })
  }, [])
  useEffect(() => {
    // The button that had the keyboard is gone or switched off in the next state.
    if (document.activeElement === document.body) panel.current?.focus()
  }, [state])
  return <section
    className="approval"
    ref={panel}
    tabIndex={-1}
    aria-live="polite"
    aria-labelledby="approval-question"
    aria-keyshortcuts="F6"
    onKeyDown={event => {
      if (event.key !== "Escape" || event.repeat || state === "verifying" || state === "reconciling") return
      // The same key press must not leave full screen as well.
      event.preventDefault()
      decide(state === "waiting" ? "decline" : "close")
    }}
  >
    <div className="question">
      {deciding ? <LockKeyhole aria-hidden /> : state === "deleted" || state === "cancelled" ? <Check aria-hidden /> : <TriangleAlert aria-hidden />}
      <div>
        {/* An agent may have written the title, so it is cut short before it could push anything else out of view. */}
        <h1 id="approval-question" title={deciding ? approval.title : undefined}>{deciding ? <>Delete “<bdi>{approval.title}</bdi>”?</> : HEADING[state]}</h1>
        {deciding ? <Subject approval={approval} end={end} /> : <p>{outcomeText(approval)}</p>}
      </div>
    </div>
    {deciding && <>
      <p className="spoken">Press F6 to answer with the keyboard.</p>
      {!seen && <p className="unseen">Scroll down to read all of it.</p>}
      <div className="choices">
        <button type="button" disabled={state !== "waiting"} onClick={() => decide("decline")}>Cancel</button>
        <button type="button" className="primary" disabled={state !== "waiting" || !settled || !seen} onClick={() => decide("approve")}>Delete</button>
      </div>
    </>}
    {!deciding && state !== "reconciling" && <div className="choices">
      {state === "unconfirmed" && <button type="button" disabled={!settled} onClick={() => decide("reconcile")}>Check again</button>}
      <button type="button" disabled={!settled} onClick={() => decide("close")}>Close</button>
    </div>}
  </section>
}

/** Everything that the approval is bound to, as the product named it. `end` is in view once the member could read all of it. */
function Subject({ approval: { product, project, account, code, revision, changedAtUtc, consequence }, end }: { approval: Approval, end: React.Ref<HTMLElement> }) {
  const changed = new Date(changedAtUtc).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
  return <>
    <p>{product} / <bdi title={project}>{project}</bdi> · {code} · {revision === undefined ? `Revision of ${changed}` : `Revision ${revision}`}</p>
    <p>{account}</p>
    <p>{consequence}</p>
    <i ref={end} />
  </>
}

const HEADING: Readonly<Record<Exclude<Approval["state"], "waiting" | "verifying">, string>> = {
  reconciling: "Checking outcome…",
  deleted: "Deleted",
  cancelled: "Cancelled",
  stale: "Review the record again before deleting.",
  failed: "Nothing was deleted",
  unconfirmed: "Outcome unknown",
}

function outcomeText({ state, product, title, reason }: Approval): string {
  switch (state) {
    case "reconciling": return `${product} didn’t answer. Workbench asks what happened and doesn’t delete again.`
    case "deleted": return `${product} confirmed that “${title}” is deleted.`
    case "cancelled": return `“${title}” is unchanged.`
    case "stale": return "Nothing was deleted. The record, the account or its access changed, or the request expired."
    case "failed": return reason ?? `${product} refused it.`
    case "unconfirmed": return `${reason ?? `${product} can’t be reached.`} “${title}” may be deleted or not.`
    case "waiting":
    case "verifying": throw new Error("An open question has no outcome")
  }
}

/** True once the element was in view, also inside a part that scrolls. */
function useSeen(element: React.RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    if (!element.current) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(({ isIntersecting }) => isIntersecting)) setSeen(true)
    })
    observer.observe(element.current)
    return () => observer.disconnect()
  }, [element])
  return seen
}

/** False for a moment after each change of the state. */
function useSettled(state: Approval["state"]): boolean {
  const [settled, setSettled] = useState<Approval["state"]>()
  useEffect(() => {
    const timer = setTimeout(() => setSettled(state), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [state])
  return settled === state
}
