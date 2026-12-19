import {
  AGENT, SETUP_ACTION, TOOL, TOOL_LABEL,
  type Agent, type Profile, type Result, type RowEvent, type Settings, type SetupAction, type Site, type Tool,
} from "@workbench/contracts"
import { useEffect, useState } from "react"

import { rowKey } from "./bridge.ts"
import { statusText, ToolRow } from "./tool-row.tsx"

interface AgentChecklistProps {
  /** First launch, before the member finished or postponed setup. */
  readonly first: boolean
  readonly computer: string
  readonly profile: Profile
  readonly rows: ReadonlyMap<string, RowEvent>
  readonly sites: readonly Site[]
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

export function AgentChecklist({ first, computer, profile, rows, sites, leave }: AgentChecklistProps) {
  const [reviewing, setReviewing] = useState<Tool>()
  const [announced, setAnnounced] = useState<Tool>()
  const [unsaved, setUnsaved] = useState<Unsaved>()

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
    const result = await saving
    if (!result.ok) setUnsaved({ choice, reason: result.error.reason })
  }

  const act = async (tool: Tool, action: SetupAction, planId?: string) => {
    setAnnounced(tool)
    if (action === SETUP_ACTION.install) setReviewing(undefined)
    const result = await window.workbench.setup({
      profile, tool, action,
      operationId: crypto.randomUUID(),
      ...(planId !== undefined && { planId }),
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

  const list = (tools: readonly Tool[]) => <ul>
    {tools.map(tool => <ToolRow
      key={tool}
      tool={tool}
      event={rows.get(rowKey(tool, profile.agent))}
      reviewing={reviewing === tool}
      act={(action, planId) => void act(tool, action, planId)}
      cancel={cancel}
      dismiss={() => setReviewing(undefined)}
      signIn={needsSignIn(tool) ? () => signIn(tool) : undefined}
    />)}
  </ul>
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
      {!first && <section aria-labelledby="products">
        <h2 id="products">Products for {TOOL_LABEL[profile.agent]}</h2>
        {list(PRODUCTS)}
        <p className="needs">The agent’s access is separate from your sign-in on the site.</p>
      </section>}
      <section aria-labelledby="background"><h2 id="background">On this computer</h2>{list(COMPUTER)}</section>
      <footer>
        {unsaved?.choice === "later" && <p className="failure" role="alert">{unsaved.reason}</p>}
        {first
          ? <button type="button" className="outlined" onClick={() => void save("later", window.workbench.defer())}>Set up later</button>
          : <button type="button" className="outlined" onClick={leave}>Back to Workspace</button>}
      </footer>
      <p className="spoken" role="status">{spoken && `${TOOL_LABEL[spoken.row.tool]}: ${statusText(spoken)}`}</p>
    </div>
  </main>
}

function check(profile: Profile, tool: Tool): void {
  void window.workbench.setup({ profile, tool, action: SETUP_ACTION.probe, operationId: crypto.randomUUID() })
}
