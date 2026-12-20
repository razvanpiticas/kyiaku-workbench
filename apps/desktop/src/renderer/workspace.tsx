import { TOOL_LABEL, type Agent, type Failure, type OpenTab, type Product, type Session, type Settings, type Shell, type Site, type Trace } from "@workbench/contracts"
import { Ellipsis } from "lucide-react"
import { useCallback, useRef, useState } from "react"

import type { Changes, News } from "./bridge.ts"
import { ConsoleTabs, nameOf } from "./console-tabs.tsx"
import { folderName } from "./folder.ts"
import { Menu } from "./menu.tsx"
import { NewTab } from "./new-tab.tsx"
import { Website } from "./products.tsx"
import { Receipts } from "./receipts.tsx"
import type { Opening } from "./start.ts"
import type { Tabs } from "./tabs.ts"
import { useActivity, type Activity } from "./terminal-views.ts"
import { Terminal } from "./terminal.tsx"
import { Thread } from "./thread.tsx"

interface WorkspaceProps {
  readonly products: readonly Product[]
  readonly sites: readonly Site[]
  readonly active: string | undefined
  readonly unsaved: string | undefined
  readonly settings: Settings
  readonly sessions: readonly Session[]
  readonly activeSession: string | undefined
  readonly news: ReadonlyMap<string, News>
  readonly changes: ReadonlyMap<string, Changes>
  readonly shells: readonly Shell[]
  readonly home: string
  readonly tabs: Tabs
  readonly trace: Trace | undefined
  readonly starting: Opening
  readonly openTools: () => void
}

/** The console stays left and the website right at every width. */
export function Workspace({
  products, sites, active, unsaved, settings, sessions, activeSession, news, changes, shells, home, tabs, trace, starting, openTools,
}: WorkspaceProps) {
  const { large } = settings
  const title = useRef<HTMLSpanElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const activity = useActivity()
  const [unsavedSize, setUnsavedSize] = useState<string>()
  const enlarge = async () => {
    setUnsavedSize(undefined)
    const result = await window.workbench.enlarge(!large)
    if (!result.ok) setUnsavedSize(result.error.reason)
  }
  const session = sessions.find(({ id }) => id === activeSession)
  const { receipts, latest } = (session && changes.get(session.id)) ?? { receipts: [] }
  const connected = sites.filter(({ access }) => access === "member").length
  const { adding, setAdding } = tabs
  const found = useCallback(() => setAdding(false), [setAdding])
  const open = (tab: OpenTab) => {
    setAdding(false)
    starting.open(tab)
  }
  const list = { settings, shells, home, open }
  return <main className="workspace">
    <section className="left" aria-label="Console">
      <div className="tools">
        <ConsoleTabs sessions={sessions} active={activeSession} home={home} news={news} tabs={tabs}><NewTab {...list} focused /></ConsoleTabs>
        <div className="grow" />
        <Menu label="Console options" trigger={<Ellipsis />} side="end">
          <button type="button" onClick={() => void enlarge()}>{large ? "Standard" : "Larger"} terminal text</button>
        </Menu>
      </div>
      <div className="notices">
        {unsavedSize !== undefined && <div className="notice"><p role="alert">{unsavedSize}</p></div>}
        {starting.refusal && <Refusal refusal={starting.refusal} openTools={openTools} dismiss={starting.dismiss} />}
        {tabs.closing && <CloseQuestion session={tabs.closing} home={home} activity={activity.get(tabs.closing.id)} tabs={tabs} />}
      </div>
      <div className="console">
        {session
          ? <Terminal key={session.id} id={session.id} label={`${nameOf(session)} terminal`} />
          : <div className="start">
            <h1>Open a tab</h1>
            <p>Product sites work without one.</p>
            <NewTab {...list} focused={adding} onFocus={found} />
            <button type="button" className="outlined" onClick={openTools}>Agents and tools</button>
          </div>}
        {session?.exitCode !== undefined && <div className="start">
          <h1>{session.shell.label} ended</h1>
          <p>It stopped with code {session.exitCode}.</p>
          <button type="button" className="outlined" onClick={() => tabs.close(session)}>Close tab</button>
        </div>}
        {session && receipts.length > 0 && <Receipts key={`${session.id} changes`} session={session.id} receipts={receipts} latest={latest} traced={trace?.operationId} source={title} />}
      </div>
      <div className="status">
        <div role="status"><Status session={session} activity={session && activity.get(session.id)} pending={starting.pending} /></div>
        {starting.pending && <button type="button" onClick={starting.cancel}>Cancel</button>}
        <i />
        <span className="connected">{connected === 1 ? "1 product" : `${connected === 0 ? "No" : connected} products`} connected</span>
      </div>
    </section>
    <Website products={products} sites={sites} active={active} unsaved={unsaved} pane={pane} />
    {trace && trace.product === active && receipts.some(({ operationId }) => operationId === trace.operationId) && <Thread trace={trace} source={title} pane={pane} />}
  </main>
}

interface StatusProps {
  readonly session: Session | undefined
  readonly activity: Activity | undefined
  readonly pending: Agent | undefined
}

function Status({ session, activity, pending }: StatusProps) {
  if (pending) return <span className="waiting">Starting {TOOL_LABEL[pending]}…</span>
  if (!session) return <span>No tab open</span>
  if (session.exitCode !== undefined) return <span>{session.shell.label} ended</span>
  if (!session.agent) return <span>{session.shell.label}</span>
  const name = TOOL_LABEL[session.agent.tool]
  switch (activity) {
    case "waiting": return <span className="waiting">{name} needs an answer</span>
    case "working": return <span className="ready">{name} is working</span>
    default: return <span className="ready">{name} ready</span>
  }
}

interface CloseQuestionProps {
  readonly session: Session
  readonly home: string
  readonly activity: Activity | undefined
  readonly tabs: Tabs
}

function CloseQuestion({ session, home, activity, tabs }: CloseQuestionProps) {
  const tab = `${nameOf(session)} ${activity ? "is" : "may be"} still working in ${folderName(session.folder, home)}.`
  return <div className="notice" role="alertdialog" aria-label="Close tab">
    <p>{tab} Closing the tab ends it.</p>
    <div className="ways">
      <button type="button" className="primary" onClick={tabs.confirm}>Close tab</button>
      <button type="button" className="outlined" autoFocus onClick={tabs.keep}>Keep it open</button>
    </div>
  </div>
}

function Refusal({ refusal, openTools, dismiss }: { refusal: Failure, openTools: () => void, dismiss: () => void }) {
  return <div className="notice">
    <p role="alert">{refusal.reason}</p>
    <div className="ways">
      {refusal.recovery !== "retry" && <button type="button" className="outlined" onClick={openTools}>Agents and tools</button>}
      <button type="button" className="outlined" onClick={dismiss}>Close</button>
    </div>
  </div>
}
