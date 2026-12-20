import { AGENT, REVEAL, TOOL_LABEL, type Agent, type Approval, type ConnectionsEvent, type Failure, type LatestOpening, type Product, type Profile, type Receipt, type Session, type Settings, type Site, type Tool, type Trace } from "@workbench/contracts"
import { Check, ChevronDown, Ellipsis, SquareTerminal } from "lucide-react"
import { useRef, useState } from "react"

import { Decision } from "./approval.tsx"
import { Menu } from "./menu.tsx"
import { Website } from "./products.tsx"
import { Receipts } from "./receipts.tsx"
import type { Starting } from "./start.ts"
import { Terminal } from "./terminal.tsx"
import { Thread } from "./thread.tsx"

interface WorkspaceProps {
  readonly products: readonly Product[]
  readonly sites: readonly Site[]
  readonly active: string | undefined
  readonly unsaved: string | undefined
  readonly settings: Settings
  readonly session: Session | undefined
  readonly receipts: readonly Receipt[]
  readonly latest: LatestOpening | undefined
  readonly trace: Trace | undefined
  readonly starting: Starting
  readonly approval: Approval | undefined
  /** Agents that were never connected to a product, without those the member put away. */
  readonly missing: ConnectionsEvent["missing"]
  readonly connect: (profile: Profile, product: Tool) => void
  readonly decline: (profile: Profile, product: Tool) => void
  readonly openTools: () => void
}

/** The console stays left and the website right at every width. */
export function Workspace({ products, sites, active, unsaved, settings, session, receipts, latest, trace, starting, approval, missing, connect, decline, openTools }: WorkspaceProps) {
  const { selected, large } = settings
  const title = useRef<HTMLSpanElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const [unsavedSize, setUnsavedSize] = useState<string>()
  const enlarge = async () => {
    setUnsavedSize(undefined)
    const result = await window.workbench.enlarge(!large)
    if (!result.ok) setUnsavedSize(result.error.reason)
  }
  const running = session !== undefined && session.exitCode === undefined
  const agent = running ? session.profile.agent : selected?.agent
  // What an agent printed before it ended stays readable until the next start.
  const shown = session && session.profile.agent === agent ? session : undefined
  const connected = sites.filter(({ access }) => access === "member").length
  const unconnected = missing.find(({ profile, product }) => profile.agent === agent && product === active)
  return <main className="workspace">
    <section className="left" aria-label="Console">
      <div className="tools">
        {agent
          ? <AgentMenu agent={agent} running={running} start={starting.start} />
          : <span className="agent"><SquareTerminal />No agent</span>}
        <div className="grow" />
        <Menu label="Console options" trigger={<Ellipsis />} side="end">
          <button type="button" onClick={() => void enlarge()}>{large ? "Standard" : "Larger"} terminal text</button>
        </Menu>
      </div>
      <div className="notices">
        {unsavedSize !== undefined && <div className="notice"><p role="alert">{unsavedSize}</p></div>}
      </div>
      <div className="console">
        {!agent && <ChooseAgent openTools={openTools} />}
        {shown && <Terminal key={shown.id} id={shown.id} label={`${TOOL_LABEL[shown.profile.agent]} terminal`} />}
        {agent && !running && <StartPanel agent={agent} ended={shown} starting={starting} openTools={openTools} />}
        {running && starting.refusal && <Refusal refusal={starting.refusal} openTools={openTools} />}
        {receipts.length > 0 && <Receipts receipts={receipts} latest={latest} traced={trace?.operationId} source={title} />}
        {approval && <Decision key={approval.id} approval={approval} />}
      </div>
      <div className="status">
        <div role="status"><Status agent={agent} running={running} ended={shown} pending={starting.pending} approval={approval} /></div>
        {starting.pending && <button type="button" onClick={starting.cancel}>Cancel</button>}
        <i />
        <span className="connected">{connected === 1 ? "1 product" : `${connected === 0 ? "No" : connected} products`} connected</span>
      </div>
    </section>
    <Website products={products} sites={sites} active={active} unsaved={unsaved} opening={receipts.find(({ reveal }) => reveal === REVEAL.opening)?.operationId} pane={pane} offer={unconnected && {
      agent: TOOL_LABEL[unconnected.profile.agent],
      connect: () => connect(unconnected.profile, unconnected.product),
      decline: () => decline(unconnected.profile, unconnected.product),
    }} />
    {trace && trace.product === active && <Thread trace={trace} source={title} pane={pane} />}
  </main>
}

interface StatusProps {
  readonly agent: Agent | undefined
  readonly running: boolean
  readonly ended: Session | undefined
  readonly pending: Agent | undefined
  readonly approval: Approval | undefined
}

function Status({ agent, running, ended, pending, approval }: StatusProps) {
  if (approval?.state === "waiting") return <span className="waiting">Awaiting approval</span>
  if (pending) return <span className="waiting">Starting {TOOL_LABEL[pending]}…</span>
  if (agent && running) return <span className="ready">{TOOL_LABEL[agent]} ready</span>
  return <span>{ended ? "Session ended" : "No agent running"}</span>
}

function ChooseAgent({ openTools }: { openTools: () => void }) {
  return <>
    <h1>Choose an agent</h1>
    <p>No agent is running. Product sites work without one.</p>
    <button type="button" className="outlined" onClick={openTools}>Agents and tools</button>
  </>
}

interface AgentMenuProps {
  readonly agent: Agent
  readonly running: boolean
  readonly start: (agent: Agent) => void
}

function AgentMenu({ agent, running, start }: AgentMenuProps) {
  return <Menu label="Choose agent" trigger={<><SquareTerminal />{TOOL_LABEL[agent]}<ChevronDown /></>} side="start">
    {Object.values(AGENT).map(choice => <button
      key={choice}
      type="button"
      aria-current={choice === agent ? "true" : undefined}
      onClick={() => { if (choice !== agent) start(choice) }}
    >{TOOL_LABEL[choice]}{choice === agent && <Check />}</button>)}
    <p>{running ? "Switching agents ends this session." : "Choosing the other agent starts it."}</p>
  </Menu>
}

interface StartPanelProps {
  readonly agent: Agent
  readonly ended: Session | undefined
  readonly starting: Starting
  readonly openTools: () => void
}

function StartPanel({ agent, ended, starting: { start, pending, refusal }, openTools }: StartPanelProps) {
  return <div className="start">
    <h1>{ended ? "Session ended" : `${TOOL_LABEL[agent]} isn’t running`}</h1>
    {refusal
      ? <Refusal refusal={refusal} openTools={openTools} />
      : <p>{ended?.exitCode ? `${TOOL_LABEL[agent]} stopped with code ${ended.exitCode}.` : "Product sites work without it."}</p>}
    <button type="button" className="primary" disabled={pending !== undefined} onClick={() => start(agent)}>Start session</button>
  </div>
}

function Refusal({ refusal, openTools }: { refusal: Failure, openTools: () => void }) {
  return <div className="refusal" role="alert">
    <p>{refusal.reason}</p>
    {refusal.recovery !== "retry" && <button type="button" className="outlined" onClick={openTools}>Agents and tools</button>}
  </div>
}
