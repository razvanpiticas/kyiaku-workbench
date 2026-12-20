import {
  AGENT, SETUP_ACTION, TOOL, TOOL_LABEL,
  type Agent, type Profile, type Result, type RowEvent, type Session, type Settings, type SetupAction, type Site, type Tool, type UpdateEvent,
} from "@workbench/contracts"
import { useEffect, useRef, useState } from "react"

import { rowKey } from "./bridge.ts"
import type { Restarting } from "./leaving.tsx"
import type { Starting } from "./start.ts"
import { statusText, ToolRow, type Step } from "./tool-row.tsx"
import { UpdateRow } from "./updates.tsx"

interface AgentChecklistProps {
  /** First launch, before the member finished or postponed setup. */
  readonly first: boolean
  /** The product whose connection was started from Workspace. */
  readonly connecting: Tool | undefined
  readonly computer: string
  readonly profile: Profile
  readonly rows: ReadonlyMap<string, RowEvent>
  /** Tools that were ready when their last check ended. */
  readonly readyTools: ReadonlySet<string>
  readonly update: UpdateEvent | undefined
  readonly restarting: Restarting
  readonly sites: readonly Site[]
  readonly session: Session | undefined
  readonly starting: Starting
  /** Returns to Workspace after setup. */
  readonly leave: () => void
}

/** A choice the host couldn't save, and the control that made it. */
interface Unsaved {
  readonly choice: "agent" | "later"
  readonly reason: string
}

const AGENTS: readonly Agent[] = [AGENT.claudeCode, AGENT.codex]
const OPTIONAL: readonly Tool[] = [TOOL.last30days, TOOL.treg]
const COMPUTER: readonly Tool[] = [TOOL.routines]
const PRODUCTS: readonly Tool[] = [TOOL.mentat, TOOL.fuseki]

export function AgentChecklist({ first, connecting, computer, profile, rows, readyTools, update, restarting, sites, session, starting, leave }: AgentChecklistProps) {
  const [reviewing, setReviewing] = useState<Tool>()
  const [announced, setAnnounced] = useState(connecting)
  const products = useRef<HTMLElement>(null)
  const [unsaved, setUnsaved] = useState<Unsaved>()

  // Its row stands below the others.
  useEffect(() => {
    if (connecting) products.current?.scrollIntoView({ block: "center" })
  }, [connecting])
  // The computer may have changed since the last visit, so every visit reads it again.
  const { agent, profileId } = profile
  useEffect(() => {
    for (const tool of AGENTS) check({ agent: tool, profileId }, tool)
  }, [profileId])
  // Choosing the other agent changes nothing about the agents themselves, so an open install review stays.
  useEffect(() => {
    for (const tool of [...OPTIONAL, ...PRODUCTS, ...COMPUTER]) check({ agent, profileId }, tool)
  }, [agent, profileId])

  const save = async (choice: Unsaved["choice"], saving: Promise<Result<Settings>>) => {
    setUnsaved(undefined)
    starting.dismiss()
    const result = await saving
    if (!result.ok) setUnsaved({ choice, reason: result.error.reason })
  }

  const act = async (tool: Tool, action: SetupAction, step?: Step) => {
    setAnnounced(tool)
    starting.dismiss()
    if (action === SETUP_ACTION.install) setReviewing(undefined)
    const result = await window.workbench.setup({
      profile, tool, action,
      operationId: crypto.randomUUID(),
      ...step,
    })
    if (action === SETUP_ACTION.preview && result.ok && result.value.plan) setReviewing(tool)
  }
  const cancel = (event: RowEvent) => void window.workbench.setup({
    profile, tool: event.row.tool, action: SETUP_ACTION.cancel, operationId: event.operationId,
  })

  // An agent gets its access only to a product whose site the member uses.
  const needsSignIn = (tool: Tool) =>
    PRODUCTS.includes(tool) && !sites.some(({ product, access }) => product === tool && access === "member")
  const signIn = (product: string) => {
    void window.workbench.signIn(product)
    leave()
  }

  const list = (tools: readonly Tool[], last?: React.ReactNode) => <ul>
    {tools.map(tool => <ToolRow
      key={rowKey(tool, profile.agent)}
      tool={tool}
      event={rows.get(rowKey(tool, profile.agent))}
      reviewing={reviewing === tool}
      act={(action, step) => void act(tool, action, step)}
      cancel={cancel}
      dismiss={() => setReviewing(undefined)}
      signIn={needsSignIn(tool) ? () => signIn(tool) : undefined}
    />)}
    {last}
  </ul>
  // Every visit checks the agent again. Continue stays on meanwhile, because a button that turns off under the member's
  // press does nothing and doesn't say why. The start checks the agent itself.
  const ready = readyTools.has(rowKey(agent, agent))
  const other = session && session.exitCode === undefined && session.profile.agent !== agent ? session.profile.agent : undefined
  const spoken = announced && rows.get(rowKey(announced, profile.agent))

  return <main className="setup">
    <div className="sheet">
      <h1>{first ? "Set up your workspace" : "Agents and tools"}</h1>
      <p className="computer">This computer <b>{computer}</b></p>
      <div className="picker">
        <fieldset>
          <legend>Agent</legend>
          {AGENTS.map(agent => <label key={agent}>
            <input
              type="radio"
              name="agent"
              checked={profile.agent === agent}
              onChange={() => void save("agent", window.workbench.select({ ...profile, agent }))}
            />
            <span>{TOOL_LABEL[agent]}</span>
          </label>)}
        </fieldset>
        <p>Both may be installed. Select one to start. <span>Profile <b>Default</b></span></p>
      </div>
      {unsaved?.choice === "agent" && <p className="failure" role="alert">{unsaved.reason}</p>}
      <section aria-labelledby="agents"><h2 id="agents">Agents</h2>{list(AGENTS)}</section>
      <section aria-labelledby="optional"><h2 id="optional">Optional tools for {TOOL_LABEL[profile.agent]}</h2>{list(OPTIONAL)}</section>
      {!first && <section aria-labelledby="products" ref={products}>
        <h2 id="products">Products for {TOOL_LABEL[profile.agent]}</h2>
        {list(PRODUCTS)}
        <p className="needs">The agent’s access is separate from your sign-in on the site.</p>
      </section>}
      <section aria-labelledby="background"><h2 id="background">On this computer</h2>{list(COMPUTER, !first && update && <UpdateRow event={update} restarting={restarting} />)}</section>
      <footer>
        {starting.refusal
          ? <p id="continue" className="failure" role="alert">{starting.refusal.reason}</p>
          : <p id="continue">{continueText(agent, ready, other)}</p>}
        {unsaved?.choice === "later" && <p className="failure" role="alert">{unsaved.reason}</p>}
        {first
          ? <button type="button" className="outlined" onClick={() => void save("later", window.workbench.defer())}>Set up later</button>
          : <button type="button" className="outlined" onClick={leave}>Back to Workspace</button>}
        <button
          type="button"
          className="primary"
          disabled={!ready || starting.pending !== undefined}
          aria-describedby="continue"
          onClick={() => starting.start(agent)}
        >{starting.pending ? "Starting…" : "Continue"}</button>
      </footer>
      <p className="spoken" role="status">{spoken && `${TOOL_LABEL[spoken.row.tool]}: ${statusText(spoken)}`}</p>
    </div>
  </main>
}

function continueText(agent: Agent, ready: boolean, running: Agent | undefined): string {
  if (!ready) return `Continue opens ${TOOL_LABEL[agent]} once it is ready.`
  return running ? `Continue ends the ${TOOL_LABEL[running]} session.` : ""
}

function check(profile: Profile, tool: Tool): void {
  void window.workbench.setup({ profile, tool, action: SETUP_ACTION.probe, operationId: crypto.randomUUID() })
}
