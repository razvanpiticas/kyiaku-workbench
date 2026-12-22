import type { Agent, Failure, RoutineNeed, RoutineRow as Row } from "@workbench/contracts"
import { useRef, useState } from "react"

import { RoutinePanel } from "./routine-panel.tsx"
import { lastWords, moment, stateWords } from "./routine-words.ts"
import { scheduleWords } from "./schedule-words.ts"

interface RoutineRowProps {
  readonly row: Row
  /** The panel of this row is the one that is open. */
  readonly isOpen: boolean
  readonly open: (isOpen: boolean) => void
  /** The agent that the panel had before the member left it to finish setup. */
  readonly agent: Agent | undefined
  /** Changes whenever something that a routine needs may have become ready. */
  readonly standing: string
  readonly finishSetup: (need: RoutineNeed, agent: Agent) => void
  /** Goes to the products' sites. */
  readonly goToSite: () => void
  readonly signIn: () => void
}

type Step = "turnOff" | "openReport"

interface Problem {
  readonly step: Step
  readonly failure: Failure
}

/** One routine of a product: when it runs, where, what came of it, and whether this computer runs it. */
export function RoutineRow({ row, isOpen, open, agent, standing, finishSetup, goToSite, signIn }: RoutineRowProps) {
  const { id, label, schedule, timeZone, nextUtc, isTicked, canManage, state, last } = row
  const tick = useRef<HTMLInputElement>(null)
  /** What is under way. A report that takes long to open keeps nobody from turning the routine off. */
  const [busy, setBusy] = useState<readonly Step[]>([])
  const [problem, setProblem] = useState<Problem>()

  const close = () => {
    open(false)
    tick.current?.focus()
  }
  /** Turning off asks nothing, because it takes nothing away. */
  const ask = async (step: Step, done?: () => void) => {
    if (busy.includes(step)) return
    setBusy(steps => [...steps, step])
    setProblem(undefined)
    try {
      const answer = await window.workbench.routines({ action: step, id })
      if (answer.ok) done?.()
      else setProblem({ step, failure: answer.error })
    } finally {
      setBusy(steps => steps.filter(other => other !== step))
    }
  }
  const change = () => {
    setProblem(undefined)
    if (isTicked) void ask("turnOff")
    else open(!isOpen)
  }

  const isOpening = busy.includes("openReport")
  const reason = `${id}-reason`
  return <li className="row routine" aria-label={label}>
    <strong>{label}</strong>
    <span className="state" data-on={state.kind === "on" || state.kind === "running"}>{busy.includes("turnOff") ? "Turning off…" : stateWords(state)}</span>
    {state.kind === "signedOut" && <button type="button" className="outlined way" onClick={signIn}>Sign in</button>}
    <span className="when">
      {scheduleWords(schedule, timeZone)}
      {nextUtc !== undefined && <span>Next <time dateTime={nextUtc}>{moment(nextUtc)}</time></span>}
    </span>
    {last && <span className="last">
      <span>{lastWords(last)}</span>
      {last.hasReport && <button type="button" className="link" aria-disabled={isOpening} onClick={() => void ask("openReport", goToSite)}>{isOpening ? "Opening…" : "Open report"}</button>}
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
    {isOpen && !isTicked && <RoutinePanel row={row} agent={agent} standing={standing} finishSetup={finishSetup} close={close} />}
  </li>
}
