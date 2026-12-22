import { AGENT, TOOL_LABEL, type Agent, type Failure, type RoutinePlan, type RoutineRow } from "@workbench/contracts"
import { useEffect, useState } from "react"

import { Review } from "./review.tsx"
import { moment } from "./routine-words.ts"
import { scheduleWords } from "./schedule-words.ts"

interface RoutinePanelProps {
  readonly row: RoutineRow
  readonly close: () => void
}

/** Everything the member should know before a routine runs on this computer. Nothing changes until they turn it on. */
export function RoutinePanel({ row, close }: RoutinePanelProps) {
  const { id, name, schedule, timeZone, nextUtc } = row
  const [chosen, choose] = useState<Agent>()
  const [plan, setPlan] = useState<RoutinePlan>()
  const [failure, setFailure] = useState<Failure>()
  const [isTurningOn, setTurningOn] = useState(false)
  useEffect(() => {
    let isCurrent = true
    void window.workbench.routines({ action: "plan", id, ...(chosen && { agent: chosen }) }).then(answer => {
      if (!isCurrent) return
      if (answer.ok) setPlan(answer.value)
      else setFailure(answer.error)
    })
    return () => { isCurrent = false }
  }, [id, chosen])

  const agent = chosen ?? plan?.agent
  const turnOn = async () => {
    if (agent === undefined || isTurningOn) return
    setTurningOn(true)
    const answer = await window.workbench.routines({ action: "turnOn", id, agent })
    setTurningOn(false)
    if (answer.ok) close()
    else setFailure(answer.error)
  }

  return <Review id="routine-panel" question={`Run ${name} on this computer?`} close={close}>
    {plan && agent !== undefined ? <dl className="plan">
      <div><dt>When</dt><dd>{scheduleWords(schedule, timeZone)}.{nextUtc !== undefined && ` Next ${moment(nextUtc)} on this computer’s clock.`}</dd></div>
      <div><dt>Computer</dt><dd>{plan.computer}</dd></div>
      <div><dt id="routine-agent">Who does the work?</dt><dd>
        <AgentChoice chosen={agent} choose={next => {
          setFailure(undefined)
          choose(next)
        }} />
        <p>{plan.agent === agent ? allowance(plan) : "Checking…"}</p>
      </dd></div>
      <div><dt>Works in {plan.product} as</dt><dd>{plan.account}. It keeps this account until you turn it off.</dd></div>
      <div><dt>May use</dt><dd>{mayUse(plan, agent)}</dd></div>
      <div><dt>Report arrives in</dt><dd>{plan.reportsTo}</dd></div>
    </dl> : !failure && <p>Checking…</p>}
    <p>It never touches your tabs, page or terminal.</p>
    {failure && <p className="refused" role="alert">Couldn’t turn this on. {failure.reason}</p>}
    <div className="choices">
      <button type="button" className="outlined" onClick={close}>Cancel</button>
      <button type="button" className="primary" aria-disabled={agent === undefined || isTurningOn} onClick={() => void turnOn()}>
        {isTurningOn ? "Turning on…" : failure ? "Retry" : "Turn on"}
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
