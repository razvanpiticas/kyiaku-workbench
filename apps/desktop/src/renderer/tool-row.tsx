import { nextAction, ROW_STATUS, SETUP_ACTION, TOOL_LABEL, type Plan, type RowEvent, type SetupAction, type SignInMethod, type Tool } from "@workbench/contracts"
import { useRef, useState } from "react"

import { failureText, isAccessDenied } from "./failure.ts"
import { Review } from "./review.tsx"
import { BackgroundConsent } from "./routines.tsx"
import { Terminal } from "./terminal.tsx"

/** What an action needs beyond its name. */
export interface Step {
  readonly planId?: string
  readonly signInMethod?: string
}

interface ToolRowProps {
  readonly tool: Tool
  readonly event: RowEvent | undefined
  readonly reviewing: boolean
  readonly act: (action: SetupAction, step?: Step) => void
  readonly cancel: (event: RowEvent) => void
  readonly dismiss: () => void
  /** Present while the product's site must be signed in to first. */
  readonly signIn?: (() => void) | undefined
}

type Next = NonNullable<ReturnType<typeof nextAction>>

const NEXT_LABEL: Readonly<Record<Next, string>> = {
  install: "Install",
  signIn: "Sign in",
  enable: "Enable",
  connect: "Connect",
  test: "Test",
}

/** Installing always starts with a review, and turning the helper on with a question. */
const NEXT_REQUEST: Readonly<Partial<Record<Next, SetupAction>>> = {
  install: SETUP_ACTION.preview,
  signIn: SETUP_ACTION.signIn,
  enable: SETUP_ACTION.enable,
  connect: SETUP_ACTION.connect,
  test: SETUP_ACTION.test,
}

const WORKING_LABEL: Readonly<Partial<Record<SetupAction, string>>> = {
  [SETUP_ACTION.install]: "Installing…",
  [SETUP_ACTION.signIn]: "Signing in…",
  [SETUP_ACTION.connect]: "Connecting…",
  [SETUP_ACTION.enable]: "Starting…",
  [SETUP_ACTION.test]: "Testing…",
}

/** The step that a running action belongs to. */
const STEP: Readonly<Partial<Record<SetupAction, Next>>> = {
  [SETUP_ACTION.preview]: "install",
  [SETUP_ACTION.install]: "install",
  [SETUP_ACTION.signIn]: "signIn",
  [SETUP_ACTION.connect]: "connect",
  [SETUP_ACTION.enable]: "enable",
  [SETUP_ACTION.test]: "test",
}

export function statusText({ row, action, failure }: RowEvent): string {
  switch (row.status) {
    case ROW_STATUS.checking: return "Checking…"
    case ROW_STATUS.working: {
      const label = WORKING_LABEL[action] ?? "Checking…"
      return row.progress === undefined ? label : `${label} ${Math.round(row.progress * 100)}%`
    }
    case ROW_STATUS.missing: return "Missing"
    case ROW_STATUS.installed: return "Installed"
    case ROW_STATUS.disconnected: return "Disconnected"
    case ROW_STATUS.ready: return "Ready"
    case ROW_STATUS.cancelled: return "Cancelled"
    case ROW_STATUS.failed: return failure ? failureText(failure) : "Failed"
  }
}

/** The row's own short state. The reason of a failure stands below it. */
function stateText(event: RowEvent): string {
  if (event.row.status !== ROW_STATUS.failed) return statusText(event)
  return isAccessDenied(event.failure) ? "Access denied" : "Not finished"
}

export function ToolRow({ tool, event, reviewing, act, cancel, dismiss, signIn }: ToolRowProps) {
  const action = useRef<HTMLButtonElement>(null)
  const [question, setQuestion] = useState<"consent" | "method">()
  const close = () => {
    dismiss()
    setQuestion(undefined)
    action.current?.focus()
  }
  const answer = (next: SetupAction, step?: Step) => {
    setQuestion(undefined)
    act(next, step)
  }
  if (!event) return <li className="row"><strong>{TOOL_LABEL[tool]}</strong><span className="state">Checking…</span></li>

  const { row, failure } = event
  // The helper starts after a question, and an agent with several ways to sign in lets the member pick one first.
  const request = (next: SetupAction) => {
    if (next === SETUP_ACTION.enable) setQuestion("consent")
    else if (next === SETUP_ACTION.signIn && row.signInMethods) setQuestion("method")
    else act(next)
  }
  const detail = [row.version, row.accountLabel].filter(Boolean).join(" · ")
  return <li className="row" data-tool={tool} data-status={row.status}>
    <strong>{TOOL_LABEL[tool]}</strong>
    <span className="detail">{detail}</span>
    <span className="state">{stateText(event)}</span>
    <span className="action"><RowAction event={event} act={request} cancel={cancel} signIn={signIn} button={action} /></span>
    {row.prerequisites.length > 0 && <p className="needs">Needs {row.prerequisites.join(" · ")}</p>}
    {row.status === ROW_STATUS.working && <progress aria-label={`${TOOL_LABEL[tool]} progress`} max={1} value={row.progress} />}
    {row.status === ROW_STATUS.failed && failure && <p className="failure" role="alert">{failure.reason}</p>}
    {reviewing && row.plan && <InstallReview tool={tool} plan={row.plan} install={planId => act(SETUP_ACTION.install, { planId })} close={close} />}
    {question === "consent" && <BackgroundConsent enable={() => answer(SETUP_ACTION.enable)} close={close} />}
    {question === "method" && row.signInMethods && <SignInChoice
      tool={tool}
      methods={row.signInMethods}
      choose={signInMethod => answer(SETUP_ACTION.signIn, { signInMethod })}
      close={close}
    />}
    {row.terminal && <div className="sign-in"><Terminal id={row.terminal} label={`Sign in to ${TOOL_LABEL[tool]}`} /></div>}
  </li>
}

interface RowActionProps {
  readonly event: RowEvent
  readonly act: (action: SetupAction) => void
  readonly cancel: (event: RowEvent) => void
  readonly signIn: (() => void) | undefined
  readonly button: React.RefObject<HTMLButtonElement | null>
}

/** Cancel stands beside the pressed button, which keeps its place and the keyboard. A second press can't reach Cancel. */
function RowAction({ cancel, ...step }: RowActionProps) {
  const { event } = step
  return <>
    {event.row.status === ROW_STATUS.working && <button type="button" className="outlined" onClick={() => cancel(event)}>Cancel</button>}
    <StepButton {...step} />
  </>
}

function StepButton({ event, act, signIn, button }: Omit<RowActionProps, "cancel">) {
  const { row, action, supported, failure } = event
  if (row.status === ROW_STATUS.working) {
    const step = STEP[action]
    return step ? <button type="button" className="outlined" ref={button} aria-disabled="true">{NEXT_LABEL[step]}</button> : null
  }
  if (row.status === ROW_STATUS.failed && failure) {
    if (failure.recovery === "instructions") {
      return <button type="button" className="outlined" onClick={() => void window.workbench.instructions(row.tool)}>Publisher setup instructions</button>
    }
    if (failure.recovery === "connect") {
      return <button type="button" className="outlined" ref={button} onClick={() => act(SETUP_ACTION.connect)}>Reconnect</button>
    }
    const repeat = action === SETUP_ACTION.install ? SETUP_ACTION.preview : action
    return <button type="button" className="outlined" ref={button} onClick={() => act(repeat)}>Retry</button>
  }
  const next = nextAction(row)
  if (!next) return null
  if (next === "connect" && signIn) {
    return <button type="button" className="outlined" ref={button} onClick={signIn}>Sign in to {TOOL_LABEL[row.tool]}</button>
  }
  const request = NEXT_REQUEST[next]
  // The row still names the next step when this version can't do it, but offers nothing to press.
  if (!request || !supported.includes(request)) return <span className="next">{NEXT_LABEL[next]}</span>
  return <button type="button" className="outlined" ref={button} onClick={() => act(request)}>{NEXT_LABEL[next]}</button>
}

interface SignInChoiceProps {
  readonly tool: Tool
  readonly methods: readonly SignInMethod[]
  readonly choose: (method: string) => void
  readonly close: () => void
}

function SignInChoice({ tool, methods, choose, close }: SignInChoiceProps) {
  return <Review id={`sign-in-${tool}`} question={`Sign in to ${TOOL_LABEL[tool]}`} close={close}>
    <p>{TOOL_LABEL[tool]} opens your browser and keeps the account itself.</p>
    <div className="methods">
      {methods.map(({ id, label }) => <button key={id} type="button" className="outlined" onClick={() => choose(id)}>{label}</button>)}
    </div>
    <div className="choices"><button type="button" className="outlined" onClick={close}>Cancel</button></div>
  </Review>
}

interface InstallReviewProps {
  readonly tool: Tool
  readonly plan: Plan
  readonly install: (planId: string) => void
  readonly close: () => void
}

function InstallReview({ tool, plan, install, close }: InstallReviewProps) {
  return <Review id={`review-${tool}`} question={`Install ${TOOL_LABEL[tool]}`} close={close}>
    <dl>
      <div><dt>Publisher</dt><dd>{plan.publisher}</dd></div>
      <div><dt>Version</dt><dd>{plan.version}</dd></div>
      <div><dt>Source</dt><dd>{plan.source}</dd></div>
      <div><dt>Operating system</dt><dd>{plan.os}</dd></div>
      <div><dt>Architecture</dt><dd>{plan.arch}</dd></div>
      <div><dt>Prerequisites</dt><dd><Lines of={plan.prerequisites} /></dd></div>
      <div><dt>Changes to this computer</dt><dd><Lines of={plan.changes} /></dd></div>
    </dl>
    <div className="choices">
      <button type="button" className="outlined" onClick={close}>Cancel</button>
      <button type="button" className="primary" onClick={() => install(plan.id)}>Install</button>
    </div>
  </Review>
}

function Lines({ of }: { of: readonly string[] }) {
  return <ul>{of.map(line => <li key={line}>{line}</li>)}</ul>
}
