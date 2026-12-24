import {
  AGENT, ROW_STATUS, SETUP_ACTION, TOOL, TOOL_LABEL,
  type Agent, type Product, type Profile, type Result, type RowEvent, type Session, type Settings, type SetupAction, type Site, type Tool, type ToolsState, type UpdateEvent,
} from "@workbench/contracts"
import { useEffect, useRef, useState } from "react"

import { rowKey } from "./bridge.ts"
import type { SetupRow } from "./finish-setup.ts"
import type { Restarting } from "./leaving.tsx"
import { ProductRow } from "./product-row.tsx"
import type { Opening } from "./start.ts"
import { statusText, ToolRow, type Step } from "./tool-row.tsx"
import { UpdateRow } from "./updates.tsx"
import { VideoEditingRow } from "./video-editing-row.tsx"

interface AgentChecklistProps {
  /** First launch, before the member finished or postponed setup. */
  readonly first: boolean
  readonly computer: string
  readonly profile: Profile
  readonly rows: ReadonlyMap<string, RowEvent>
  /** Tools that were ready when their last check ended. */
  readonly readyTools: ReadonlySet<string>
  readonly update: UpdateEvent | undefined
  readonly restarting: Restarting
  /** Missing while this member isn't offered them. */
  readonly videoTools: ToolsState | undefined
  readonly products: readonly Product[]
  readonly sites: readonly Site[]
  readonly sessions: readonly Session[]
  readonly starting: Opening
  /** The row that a routine waits for. The list opens there. */
  readonly needed: SetupRow | undefined
  /** Goes to Workspace. */
  readonly leave: () => void
  /** Goes to Workspace for a step that the list still waits for. */
  readonly goToSite: () => void
  /** Goes to a tab of the console. */
  readonly goTo: (session: string) => void
}

/** A choice the host couldn't save, and the control that made it. */
interface Unsaved {
  readonly choice: "agent" | "later"
  readonly reason: string
}

const AGENTS: readonly Agent[] = [AGENT.claudeCode, AGENT.codex]
const OPTIONAL: readonly Tool[] = [TOOL.last30days, TOOL.treg]
const COMPUTER: readonly Tool[] = [TOOL.routines]

export function AgentChecklist({ first, computer, profile, rows, readyTools, update, restarting, videoTools, products, sites, sessions, starting, needed, leave, goToSite, goTo }: AgentChecklistProps) {
  const [reviewing, setReviewing] = useState<Tool>()
  const [announced, setAnnounced] = useState<Tool>()
  const [unsaved, setUnsaved] = useState<Unsaved>()

  const sheet = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!needed) return
    const row = sheet.current?.querySelector<HTMLElement>("tool" in needed ? `[data-tool="${needed.tool}"]` : `[data-product="${needed.product}"]`)
    if (!row) return
    // The keyboard goes on from this row. Its button may not be there before the check ended.
    row.tabIndex = -1
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: "center" })
  }, [needed])

  // The computer may have changed since the last visit, so every visit reads it again.
  const { agent, profileId } = profile
  useEffect(() => {
    for (const tool of AGENTS) check({ agent: tool, profileId }, tool)
  }, [profileId])
  // Choosing the other agent changes nothing about the agents themselves, so an open install review stays.
  useEffect(() => {
    for (const tool of [...OPTIONAL, ...COMPUTER]) check({ agent, profileId }, tool)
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

  const shown = useShownRows([...AGENTS, ...OPTIONAL, ...COMPUTER].map(tool => rowKey(tool, profile.agent)), rows)
  const list = (tools: readonly Tool[], last?: React.ReactNode) => <ul>
    {tools.map(tool => <ToolRow
      key={rowKey(tool, profile.agent)}
      tool={tool}
      event={shown.get(rowKey(tool, profile.agent))}
      reviewing={reviewing === tool}
      act={(action, step) => void act(tool, action, step)}
      cancel={cancel}
      dismiss={() => setReviewing(undefined)}
    />)}
    {last}
  </ul>
  // Every visit checks the agent again. Continue stays on meanwhile, because a button that turns off under the member's
  // press does nothing and doesn't say why. The start checks the agent itself.
  const ready = readyTools.has(rowKey(agent, agent))
  const running = sessions.find(session => session.agent?.tool === agent)
  const spoken = announced && rows.get(rowKey(announced, profile.agent))

  return <main className="setup">
    <div className="sheet" ref={sheet}>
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
        <h2 id="products">Products</h2>
        <ul>{products.map(({ id, label }) => <ProductRow key={id} label={label} site={sites.find(({ product }) => product === id)} goToSite={goToSite} />)}</ul>
        <p className="needs">Claude Code and Codex work as the account that is signed in on the product’s tab.</p>
      </section>}
      <section aria-labelledby="background"><h2 id="background">On this computer</h2>{list(COMPUTER, !first && <>
        {update && <UpdateRow event={update} restarting={restarting} />}
        {videoTools && <VideoEditingRow tools={videoTools} />}
      </>)}</section>
      <footer>
        {starting.refusal
          ? <p id="continue" className="failure" role="alert">{starting.refusal.reason}</p>
          : <p id="continue">{continueText(agent, ready)}</p>}
        {unsaved?.choice === "later" && <p className="failure" role="alert">{unsaved.reason}</p>}
        {first
          ? <button type="button" className="outlined" onClick={() => void save("later", window.workbench.defer())}>Set up later</button>
          : <button type="button" className="outlined" onClick={leave}>Back to Workspace</button>}
        <button
          type="button"
          className="primary"
          disabled={!ready || starting.pending !== undefined}
          aria-describedby="continue"
          onClick={() => running ? goTo(running.id) : starting.open({ agent })}
        >{starting.pending ? "Starting…" : "Continue"}</button>
      </footer>
      <p className="spoken" role="status">{spoken && `${TOOL_LABEL[spoken.row.tool]}: ${statusText(spoken)}`}</p>
    </div>
  </main>
}

/**
 * What each row shows. The first result of a row gives it its lines, which moves every button below it, so a press could
 * land beside the button it aimed at. The results of the first checks therefore appear together, once none is left.
 * A row that showed a result keeps its lines while it is checked again, so later checks and the member's own steps show
 * at once.
 */
function useShownRows(keys: readonly string[], rows: ReadonlyMap<string, RowEvent>): ReadonlyMap<string, RowEvent> {
  const [shown, setShown] = useState<Shown>({ events: new Map(), known: new Set() })
  const next = rowsToShow(keys, rows, shown)
  if (next !== shown) setShown(next)
  return next.events
}

interface Shown {
  readonly events: ReadonlyMap<string, RowEvent>
  /** Rows that showed a result once. */
  readonly known: ReadonlySet<string>
}

function rowsToShow(keys: readonly string[], rows: ReadonlyMap<string, RowEvent>, shown: Shown): Shown {
  // A row that never showed a result and still waits for one.
  const waiting = keys.some(key => {
    const event = rows.get(key)
    return !shown.known.has(key) && (event === undefined || event.row.status === ROW_STATUS.checking)
  })
  const events = new Map<string, RowEvent>()
  const known = new Set(shown.known)
  for (const key of keys) {
    const event = rows.get(key)
    const before = shown.events.get(key)
    const held = waiting && !shown.known.has(key) && event?.action === SETUP_ACTION.probe && event.row.status !== ROW_STATUS.checking
    const show = held ? before : event
    if (!show) continue
    events.set(key, show)
    if (show.row.status !== ROW_STATUS.checking) known.add(key)
  }
  const same = events.size === shown.events.size && [...events].every(([key, event]) => shown.events.get(key) === event) && known.size === shown.known.size
  return same ? shown : { events, known }
}

function continueText(agent: Agent, ready: boolean): string {
  return ready ? "" : `Continue opens ${TOOL_LABEL[agent]} once it is ready.`
}

function check(profile: Profile, tool: Tool): void {
  void window.workbench.setup({ profile, tool, action: SETUP_ACTION.probe, operationId: crypto.randomUUID() })
}
