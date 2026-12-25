import { AGENT, needWords, TOOL_LABEL, type Agent, type Failure, type RoutineNeed, type RoutinePlan, type RoutineRow } from "@workbench/contracts"
import { useEffect, useState } from "react"

import { Review } from "./review.tsx"
import { moment } from "./routine-words.ts"
import { scheduleWords } from "./schedule-words.ts"

interface RoutinePanelProps {
  readonly row: RoutineRow
  /** The agent that was chosen before the member left to finish setup. */
  readonly agent: Agent | undefined
  /** Changes whenever something that the routine needs may have become ready. */
  readonly standing: string
  readonly finishSetup: (need: RoutineNeed, agent: Agent) => void
  readonly close: () => void
}

/** Everything the member should know before a routine runs on this computer, or moves to it. Nothing changes until they say so. */
export function RoutinePanel({ row, agent: before, standing, finishSetup, close }: RoutinePanelProps) {
  const { id, name, schedule, timeZone, projects, nextUtc, state } = row
  const [chosen, choose] = useState(before)
  const [plan, setPlan] = useState<RoutinePlan>()
  const [failure, setFailure] = useState<Failure>()
  const [isWorking, setWorking] = useState(false)
  // Somebody may have changed it since the page asked last. The row says so, and then the plan is read again.
  useEffect(() => { void window.workbench.routines({ action: "refresh" }) }, [])
  const runs = JSON.stringify(state)
  useEffect(() => {
    let isCurrent = true
    void window.workbench.routines({ action: "plan", id, ...(chosen && { agent: chosen }) }).then(answer => {
      if (!isCurrent) return
      if (answer.ok) setPlan(answer.value)
      else setFailure(answer.error)
    })
    return () => { isCurrent = false }
  }, [id, chosen, standing, runs])

  const agent = chosen ?? plan?.agent
  const isChecked = plan !== undefined && plan.agent === agent
  const from = plan?.runsOn
  const other = plan ? from?.name : state.kind === "elsewhere" ? state.computer : undefined
  const isMissing = isChecked && plan.needs.length > 0
  const hasNoProjects = projects?.length === 0
  const isOff = !isChecked || isMissing || hasNoProjects || isWorking
  const reasons = [...hasNoProjects ? ["routine-scans"] : [], ...isMissing ? ["routine-needs"] : []].join(" ")
  const runHere = async () => {
    if (isOff || agent === undefined) return
    setWorking(true)
    const answer = await window.workbench.routines(from ? { action: "move", id, agent, from: from.id } : { action: "turnOn", id, agent })
    setWorking(false)
    if (!answer.ok) return setFailure(answer.error)
    if (!answer.value) return close()
    // Another computer was faster, so the member reads about that one.
    setFailure(undefined)
    setPlan(answer.value)
  }

  return <Review id="routine-panel" question={other === undefined ? `Run ${name} on this computer?` : `${other} runs this now`} close={close}>
    {plan && agent !== undefined ? <dl className="plan">
      <div><dt>When</dt><dd>{scheduleWords(schedule, timeZone)}.{nextUtc !== undefined && ` Next ${moment(nextUtc)} on this computer’s clock.`}</dd></div>
      <div><dt>Computer</dt><dd>{plan.computer}</dd></div>
      {projects && <div><dt>Scans</dt><dd id="routine-scans">{hasNoProjects ? `No project yet. In ${plan.product}, a project needs its idea written and, on its Routines tab, “Include this project” switched on. Then turn this on.` : projects.join(", ")}</dd></div>}
      <div><dt id="routine-agent">Who does the work?</dt><dd>
        <AgentChoice chosen={agent} choose={next => {
          setFailure(undefined)
          choose(next)
        }} />
        <p>{isChecked ? allowance(plan) : "Checking…"}</p>
      </dd></div>
      <div><dt>Works in {plan.product} as</dt><dd>{plan.account}. It keeps this account until you turn it off.</dd></div>
      <div><dt>May use</dt><dd>{mayUse(plan, agent)}</dd></div>
      <div><dt>Report arrives in</dt><dd>{plan.reportsTo}</dd></div>
    </dl> : !failure && <p>Checking…</p>}
    <p>It never touches your tabs, page or terminal.</p>
    {from && <p>Its instructions, schedule and earlier runs stay as they are. {from.isPluginHere ? "The plugin" : from.name} stops starting it.</p>}
    {plan?.pluginEntry && <p>The plugin’s entry is removed from this computer.</p>}
    {isMissing && <ul className="missing">{plan.needs.map(need => <li key={need.kind}>
      <span>{needWords(need)}</span>
      <button type="button" className="outlined" aria-label={`Finish setup: ${needWords(need)}`} onClick={() => finishSetup(need, plan.agent)}>Finish setup</button>
    </li>)}</ul>}
    {failure && <p className="refused" role="alert">{from ? `Couldn’t move this routine. ${from.name} still runs it.` : `Couldn’t turn this on. ${failure.reason}`}</p>}
    <div className="choices">
      {isMissing && <p id="routine-needs">Finish setup first.</p>}
      <button type="button" className="outlined" onClick={close}>Cancel</button>
      <button type="button" className="primary" aria-disabled={isOff} aria-describedby={reasons || undefined} onClick={() => void runHere()}>
        {isWorking ? from ? "Moving…" : "Turning on…" : failure ? "Retry" : other === undefined ? "Turn on" : "Move here"}
      </button>
    </div>
  </Review>
}

function AgentChoice({ chosen, choose }: { chosen: Agent, choose: (agent: Agent) => void }) {
  return <div className="picker" role="radiogroup" aria-labelledby="routine-agent"><fieldset>
    {Object.values(AGENT).map(agent => <label key={agent}>
      <input type="radio" name="routine-agent" value={agent} checked={agent === chosen} onChange={() => choose(agent)} />
      <span>{TOOL_LABEL[agent]}</span>
    </label>)}
  </fieldset></div>
}

function allowance({ agent, agentAccount }: RoutinePlan): string {
  return `Uses the allowance of ${agentAccount ?? `the account signed in to ${TOOL_LABEL[agent]}`}.`
}

function mayUse({ product, paidServices }: RoutinePlan, agent: Agent): string {
  const free = `${product}’s tools, the web and your own tools in ${TOOL_LABEL[agent]}`
  return paidServices.length === 0 ? `${free}. No paid service.` : `${free}, and ${paidServices.join(" and ")}, which costs balance, because its instructions name it.`
}
