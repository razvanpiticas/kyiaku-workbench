import { QUESTION_STATE, TOOL_LABEL, type Agent, type ConsoleQuestion, type Failure, type OpenTab, type Product, type Session, type Settings, type Shell, type Site, type TextSize, type Trace } from "@workbench/contracts"
import { Ellipsis } from "lucide-react"
import { useCallback, useRef, useState } from "react"

import type { Changes, News } from "./bridge.ts"
import { ConsoleTabs, nameOf } from "./console-tabs.tsx"
import { folderName } from "./folder.ts"
import { Menu } from "./menu.tsx"
import { Messages, MESSAGES_KEY } from "./messages.tsx"
import { NewTab } from "./new-tab.tsx"
import { Website } from "./products.tsx"
import type { Opening } from "./start.ts"
import type { Tabs } from "./tabs.ts"
import { useActivity, type Activity } from "./terminal-views.ts"
import { Terminal } from "./terminal.tsx"
import { TextSizes } from "./text-sizes.tsx"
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
  readonly questions: ReadonlyMap<string, readonly ConsoleQuestion[]>
  readonly shells: readonly Shell[]
  readonly start: string
  readonly tabs: Tabs
  readonly trace: Trace | undefined
  readonly starting: Opening
  readonly openTools: () => void
}

/** The console stays left and the website right at every width. */
export function Workspace({
  products, sites, active, unsaved, settings, sessions, activeSession, news, changes, questions, shells, start, tabs, trace, starting, openTools,
}: WorkspaceProps) {
  const title = useRef<HTMLSpanElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const activity = useActivity()
  const [unsavedSize, setUnsavedSize] = useState<string>()
  const resize = async (size: TextSize) => {
    setUnsavedSize(undefined)
    const result = await window.workbench.textSize(size)
    if (!result.ok) setUnsavedSize(result.error.reason)
  }
  const session = sessions.find(({ id }) => id === activeSession)
  const { receipts, lists, latest } = (session && changes.get(session.id)) ?? { receipts: [], lists: [] }
  const asked = (session && questions.get(session.id)) ?? []
  const waiting = new Set([...questions].filter(([, all]) => all.some(({ state }) => state === QUESTION_STATE.open)).map(([id]) => id))
  const connected = sites.filter(({ access }) => access === "member").length
  const { adding, setAdding } = tabs
  const found = useCallback(() => setAdding(false), [setAdding])
  const open = (tab: OpenTab) => {
    setAdding(false)
    setPicked(undefined)
    starting.open(tab)
  }
  // Picking another folder closes the list, because the system's window takes the focus. It opens again then, with that folder chosen.
  const [picked, setPicked] = useState<string>()
  const reopen = useCallback((folder: string) => {
    setPicked(folder)
    setAdding(true)
  }, [setAdding])
  const list = { settings, shells, start, open, picked, reopen }
  return <main className="workspace">
    <section className="left" aria-label="Console">
      <div className="tools">
        <ConsoleTabs sessions={sessions} active={activeSession} news={news} waiting={waiting} tabs={tabs}><NewTab {...list} focused /></ConsoleTabs>
        <div className="grow" />
        <Menu label="Console options" trigger={<Ellipsis />} side="end">
          <TextSizes current={settings.textSize} choose={size => void resize(size)} />
        </Menu>
      </div>
      <div className="notices">
        {unsavedSize !== undefined && <div className="notice"><p role="alert">{unsavedSize}</p></div>}
        {starting.refusal && <Refusal refusal={starting.refusal} openTools={openTools} dismiss={starting.dismiss} />}
        {tabs.closing && <CloseQuestion session={tabs.closing} activity={activity.get(tabs.closing.id)} tabs={tabs} />}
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
        {session && receipts.length + lists.length + asked.length > 0 && <Messages
          key={`${session.id} messages`} session={session.id} agent={nameOf(session)} receipts={receipts} lists={lists} questions={asked} latest={latest}
          traced={trace?.operationId} source={title}
        />}
      </div>
      <div className="status">
        <div role="status"><Status session={session} activity={session && (waiting.has(session.id) ? "asking" : activity.get(session.id))} pending={starting.pending} /></div>
        {starting.pending && <button type="button" onClick={starting.cancel}>Cancel</button>}
        <i />
        <span className="connected">Signed in to {connected} of {sites.length} sites</span>
      </div>
    </section>
    <Website products={products} sites={sites} active={active} unsaved={unsaved} pane={pane} />
    {trace && trace.product === active && receipts.some(({ operationId }) => operationId === trace.operationId) && <Thread trace={trace} source={title} pane={pane} />}
  </main>
}

interface StatusProps {
  readonly session: Session | undefined
  /** Asking is a question of the agent in the console. */
  readonly activity: Activity | "asking" | undefined
  readonly pending: Agent | undefined
}

function Status({ session, activity, pending }: StatusProps) {
  if (pending) return <span className="waiting">Starting {TOOL_LABEL[pending]}…</span>
  if (!session) return <span>No tab open</span>
  if (session.exitCode !== undefined) return <span>{session.shell.label} ended</span>
  if (!session.agent) return <span>{session.shell.label}</span>
  const name = TOOL_LABEL[session.agent.tool]
  switch (activity) {
    case "asking": return <span className="waiting">{name} needs an answer<kbd>{MESSAGES_KEY}</kbd></span>
    case "waiting": return <span className="waiting">{name} needs an answer</span>
    case "working": return <span className="ready">{name} is working</span>
    default: return <span className="ready">{name} ready</span>
  }
}

interface CloseQuestionProps {
  readonly session: Session
  readonly activity: Activity | undefined
  readonly tabs: Tabs
}

function CloseQuestion({ session, activity, tabs }: CloseQuestionProps) {
  const tab = `${nameOf(session)} ${activity ? "is" : "may be"} still working in ${folderName(session.folder)}.`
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
