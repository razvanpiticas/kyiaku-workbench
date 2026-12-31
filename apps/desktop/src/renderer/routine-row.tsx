import { needWords, type Agent, type Failure, type RoutineNeed, type RoutineRow as Row } from "@workbench/contracts"
import { useRef, useState, type RefObject } from "react"

import { RoutinePanel } from "./routine-panel.tsx"
import { hasFailed, markOf } from "./routine-groups.ts"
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
  /** Without an agent there is no panel to come back to. */
  readonly finishSetup: (need: RoutineNeed, agent: Agent | undefined) => void
  /** Goes to the products' sites. */
  readonly goToSite: () => void
  readonly signIn: () => void
}

type Step = "turnOff" | "runNow" | "stop" | "openReport" | "openQuestion" | "removeEntry"

interface Problem {
  readonly step: Step
  readonly failure: Failure
}

/** What the member reads before the reason. A Run now that its product refuses has the product's own sentence. */
const FAILED: Readonly<Record<Step, string>> = {
  turnOff: "Couldn’t turn this off.",
  runNow: "",
  stop: "Couldn’t stop this.",
  openReport: "Couldn’t open the report.",
  openQuestion: "Couldn’t open the question.",
  removeEntry: "Couldn’t remove the plugin’s old entry.",
}

/** One routine of a product: when it runs, where, what came of it, and whether this computer runs it. */
export function RoutineRow({ row, isOpen, open, agent, standing, finishSetup, goToSite, signIn }: RoutineRowProps) {
  const { id, label, name, schedule, timeZone, projects, nextUtc, isOn, isTicked, adminOnly, canManage, state, last, leftEntry } = row
  const tick = useRef<HTMLInputElement>(null)
  const report = useRef<HTMLButtonElement>(null)
  const question = useRef<HTMLButtonElement>(null)
  const runOrStop = useRef<HTMLButtonElement>(null)
  /** What is under way. A report that takes long to open keeps nobody from turning the routine off. */
  const [busy, setBusy] = useState<readonly Step[]>([])
  const [problem, setProblem] = useState<Problem>()
  /** What a Run now lacked. */
  const [needs, setNeeds] = useState<readonly RoutineNeed[]>([])

  const close = () => {
    open(false)
    tick.current?.focus()
  }
  /** None of these asks first, because none takes anything away. */
  const ask = async (step: Step) => {
    if (busy.includes(step)) return
    setBusy(steps => [...steps, step])
    setProblem(undefined)
    setNeeds([])
    try {
      const answer = await window.workbench.routines({ action: step, id })
      if (answer.ok) {
        if (step === "openReport" || step === "openQuestion") goToSite()
        setNeeds(answer.value?.needs ?? [])
      }
      else setProblem({ step, failure: answer.error })
    } finally {
      setBusy(steps => steps.filter(other => other !== step))
    }
  }
  /** The message goes with its button, so the keyboard goes back to what it was about. */
  const retry = (step: Step) => {
    const about: Readonly<Record<Step, RefObject<HTMLElement | null>>> = { turnOff: tick, removeEntry: tick, runNow: runOrStop, stop: runOrStop, openReport: report, openQuestion: question }
    about[step].current?.focus()
    void ask(step)
  }
  const change = () => {
    setProblem(undefined)
    if (isTicked) void ask("turnOff")
    else open(!isOpen)
  }

  const isOpening = busy.includes("openReport")
  const run = state.kind === "running" || busy.includes("stop") ? "stop" : "runNow"
  const isAtIt = busy.includes(run)
  const hasNext = isOn && nextUtc !== undefined
  const reason = `${id}-reason`
  return <li className="routine" id={id} aria-label={label} tabIndex={-1} data-off={state.kind === "off"}>
    <label className="tick" title="Run automatically on this computer">
      <input
        type="checkbox"
        ref={tick}
        checked={isTicked}
        disabled={!canManage}
        aria-label={`Run ${label} automatically on this computer`}
        aria-describedby={canManage ? undefined : reason}
        onChange={change}
      />
    </label>
    <strong>{name}</strong>
    <span className="state" data-mark={markOf(row)}>{busy.includes("turnOff") ? "Turning off…" : stateWords(state)}</span>
    {state.kind === "signedOut" && <button type="button" className="outlined way" onClick={signIn}>Sign in</button>}
    {state.kind === "question" && <button type="button" ref={question} className="outlined way" aria-disabled={busy.includes("openQuestion")} onClick={() => void ask("openQuestion")}>{busy.includes("openQuestion") ? "Opening…" : "Open question"}</button>}
    <span className="when">{scheduleWords(schedule, timeZone)}</span>
    {/* One that is off has no next time. */}
    {(hasNext || last) && <span className="last">
      {hasNext && <span>Next <time dateTime={nextUtc}>{moment(nextUtc)}</time></span>}
      {last && <span data-failed={hasFailed(row)}>{lastWords(last)}</span>}
      {last?.hasReport && <button type="button" ref={report} className="link" aria-disabled={isOpening} onClick={() => void ask("openReport")}>{isOpening ? "Opening…" : "Open report"}</button>}
    </span>}
    {projects && projects.length > 0 && <span className="scope">Works on {projects.join(", ")}</span>}
    {adminOnly && <span className="scope">Only administrators see this one</span>}
    <button
      type="button"
      ref={runOrStop}
      className="outlined run"
      aria-disabled={isAtIt}
      title={run === "runNow" ? "Runs once now, on this computer. Its next time stays." : undefined}
      onClick={() => void ask(run)}
    >{run === "stop" ? isAtIt ? "Stopping…" : "Stop" : isAtIt ? "Starting…" : "Run now"}</button>
    {!canManage && <p className="needs" id={reason}>You need permission to manage this project’s routines.</p>}
    {problem && <div className="problem" role="alert">
      <p>{FAILED[problem.step]} {problem.failure.reason}</p>
      {problem.step !== "runNow" && <button type="button" className="outlined" onClick={() => retry(problem.step)}>Retry</button>}
    </div>}
    {needs.map(need => <div key={need.kind} className="problem" role="alert">
      <p>{needWords(need)}</p>
      <button type="button" className="outlined" onClick={() => finishSetup(need, undefined)}>Finish setup</button>
    </div>)}
    {leftEntry !== undefined && <div className="problem" role="alert">
      <p>This computer runs it now. The plugin’s old entry couldn’t be removed: {leftEntry}. It starts nothing.</p>
      <button type="button" className="outlined" aria-disabled={busy.includes("removeEntry")} onClick={() => retry("removeEntry")}>Retry</button>
    </div>}
    {isOpen && !isTicked && <RoutinePanel row={row} agent={agent} standing={standing} finishSetup={finishSetup} close={close} />}
  </li>
}
