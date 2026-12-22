import type { Failure, RoutineRow as Row } from "@workbench/contracts"
import { useRef, useState } from "react"

import { RoutinePanel } from "./routine-panel.tsx"
import { lastWords, moment, stateWords } from "./routine-words.ts"
import { scheduleWords } from "./schedule-words.ts"

interface RoutineRowProps {
  readonly row: Row
  /** The panel of this row is the one that is open. */
  readonly isOpen: boolean
  readonly open: (isOpen: boolean) => void
  /** Goes to the products' sites. */
  readonly goToSite: () => void
}

interface Problem {
  readonly step: "turnOff" | "openReport"
  readonly failure: Failure
}

/** One routine of a product: when it runs, where, what came of it, and whether this computer runs it. */
export function RoutineRow({ row, isOpen, open, goToSite }: RoutineRowProps) {
  const { id, label, schedule, timeZone, nextUtc, isTicked, canManage, state, last } = row
  const tick = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<Problem["step"]>()
  const [problem, setProblem] = useState<Problem>()

  const close = () => {
    open(false)
    tick.current?.focus()
  }
  /** Turning off asks nothing, because it takes nothing away. */
  const ask = async (step: Problem["step"], done?: () => void) => {
    if (busy) return
    setBusy(step)
    setProblem(undefined)
    const answer = await window.workbench.routines({ action: step, id })
    setBusy(undefined)
    if (answer.ok) done?.()
    else setProblem({ step, failure: answer.error })
  }
  const change = () => {
    setProblem(undefined)
    if (isTicked) void ask("turnOff")
    else open(!isOpen)
  }

  const reason = `${id}-reason`
  return <li className="row routine" aria-label={label}>
    <strong>{label}</strong>
    <span className="state" data-on={state.kind === "on" || state.kind === "running"}>{busy === "turnOff" ? "Turning off…" : stateWords(state)}</span>
    <span className="when">
      {scheduleWords(schedule, timeZone)}
      {nextUtc !== undefined && <span>Next <time dateTime={nextUtc}>{moment(nextUtc)}</time></span>}
    </span>
    {last && <span className="last">
      <span>{lastWords(last)}</span>
      {last.hasReport && <button type="button" className="link" aria-disabled={busy === "openReport"} onClick={() => void ask("openReport", goToSite)}>Open report</button>}
    </span>}
    <label className="tick">
      <input
        type="checkbox"
        ref={tick}
        checked={isTicked}
        disabled={!canManage}
        aria-label={`Run ${label} automatically on this computer`}
        aria-describedby={canManage ? undefined : reason}
        onChange={change}
      />
      <span>Run automatically on this computer</span>
    </label>
    {!canManage && <p className="needs" id={reason}>You need permission to manage this project’s routines.</p>}
    {problem && <div className="problem" role="alert">
      <p>{problem.step === "turnOff" ? "Couldn’t turn this off." : "Couldn’t open the report."} {problem.failure.reason}</p>
      <button type="button" className="outlined" onClick={() => void ask(problem.step, problem.step === "openReport" ? goToSite : undefined)}>Retry</button>
    </div>}
    {isOpen && !isTicked && <RoutinePanel row={row} close={close} />}
  </li>
}
