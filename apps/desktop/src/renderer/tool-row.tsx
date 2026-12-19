import { nextAction, ROW_STATUS, SETUP_ACTION, TOOL_LABEL, type Agent, type Plan, type Row, type RowEvent, type SetupAction, type SignInMethod, type Tool } from "@workbench/contracts"
import { Ellipsis } from "lucide-react"
import { useRef, useState } from "react"

import { failureText, isAccessDenied } from "./failure.ts"
import { Menu } from "./menu.tsx"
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
  [SETUP_ACTION.disconnect]: "Disconnecting…",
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
  const [question, setQuestion] = useState<"consent" | "method" | "disconnect">()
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
  // Another step would be refused while one is running.
  const removable = row.status === ROW_STATUS.checking || row.status === ROW_STATUS.working ? undefined : row.disconnect
  const detail = [row.version, row.accountLabel].filter(Boolean).join(" · ")
  return <li className="row" data-tool={tool} data-status={row.status}>
    <strong>{TOOL_LABEL[tool]}</strong>
    <span className="detail">{detail}</span>
    <span className="state">{stateText(event)}</span>
    <span className="action">
      <RowAction event={event} act={request} cancel={cancel} signIn={signIn} button={action} />
      {removable && <Menu label={`More for ${TOOL_LABEL[tool]}`} trigger={<Ellipsis />} side="end">
        {/* The list opens below the last visible line when the row stands at the bottom. */}
        <button type="button" ref={showWhole} onClick={() => setQuestion("disconnect")}>Disconnect</button>
      </Menu>}
    </span>
    {row.prerequisites.length > 0 && <p className="needs">Needs {row.prerequisites.join(" · ")}</p>}
    <Facts row={row} cause={failure?.reason} />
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
    {question === "disconnect" && removable && <Disconnection
      tool={tool}
      agent={event.profile.agent}
      changes={removable}
      disconnect={() => answer(SETUP_ACTION.disconnect)}
      close={close}
    />}
    {row.terminal && <div className="sign-in"><Terminal id={row.terminal} label={`Sign in to ${TOOL_LABEL[tool]}`} /></div>}
  </li>
}

function showWhole(element: HTMLElement | null): void {
  element?.scrollIntoView({ block: "nearest" })
}

/** What the member should know about an optional tool before using it. The cause of a failure already has its own line. */
function Facts({ row, cause }: { readonly row: Row, readonly cause: string | undefined }) {
  const facts = [
    ["Research", row.research === cause ? undefined : row.research],
    ["Scanner compatibility", row.scanner],
    ["Permissions", row.permissions?.join(" · ")],
    ["Paid sources", row.costs?.join(" ")],
  ] as const
  if (!facts.some(([, text]) => text)) return null
  return <dl className="facts">
    {facts.map(([label, text]) => text && <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}
    {row.costs && <div><dt>Limits</dt><dd>
      <button type="button" className="link" onClick={() => void window.workbench.instructions(row.tool)}>Check provider limits</button>
    </dd></div>}
  </dl>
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
    // A check can find out that another step is needed first.
    if (failure.recovery === "connect" || (failure.recovery === "signIn" && action !== SETUP_ACTION.signIn)) {
      const step = failure.recovery
      return <button type="button" className="outlined" ref={button} onClick={() => act(SETUP_ACTION[step])}>
        {isAccessDenied(failure) ? "Reconnect" : NEXT_LABEL[step]}
      </button>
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

interface DisconnectionProps {
  readonly tool: Tool
  readonly agent: Agent
  readonly changes: readonly string[]
  readonly disconnect: () => void
  readonly close: () => void
}

function Disconnection({ tool, agent, changes, disconnect, close }: DisconnectionProps) {
  return <Review id={`disconnect-${tool}`} question={`Disconnect ${TOOL_LABEL[tool]} from ${TOOL_LABEL[agent]}`} close={close}>
    <Lines of={changes} />
    <div className="choices">
      <button type="button" className="outlined" onClick={close}>Cancel</button>
      <button type="button" className="primary" onClick={disconnect}>Disconnect</button>
    </div>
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
